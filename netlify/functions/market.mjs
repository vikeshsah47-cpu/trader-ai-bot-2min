```text
export default async (request) => {
    const headers = {
        "Content-Type": "application/json",
        "Cache-Control": "no-store, no-cache, must-revalidate",
        "Pragma": "no-cache",
        "Access-Control-Allow-Origin": "*"
    };

    const json = (data, status = 200) =>
        new Response(JSON.stringify(data), { status, headers });

    if (request.method === "OPTIONS") {
        return new Response(null, { status: 204, headers });
    }

    try {
        const url = new URL(request.url);
        const symbol = (url.searchParams.get("symbol") || "").toUpperCase().trim();
        const includePrice = url.searchParams.get("includePrice") === "1";
        const expectedCloseParam = url.searchParams.get("expectedClose");
        const expectedClose = expectedCloseParam ? Number(expectedCloseParam) : NaN;

        const allowedPairs = [
            "AUD/USD", "EUR/USD", "GBP/USD", "USD/JPY", "USD/CAD",
            "USD/CHF", "EUR/GBP", "EUR/JPY", "GBP/JPY", "AUD/JPY"
        ];

        if (!allowedPairs.includes(symbol)) {
            return json({ error: "Invalid Forex pair" }, 400);
        }

        const apiKey =
            (typeof Deno !== "undefined" && Deno.env?.get("TWELVE_DATA_API_KEY")) ||
            process.env.TWELVE_DATA_API_KEY;

        if (!apiKey) {
            return json({ error: "Twelve Data API key missing" }, 500);
        }

        const apiURL = new URL("https://api.twelvedata.com/time_series");
        apiURL.searchParams.set("symbol", symbol);
        apiURL.searchParams.set("interval", "1min");
        apiURL.searchParams.set("outputsize", "300");
        apiURL.searchParams.set("timezone", "UTC");
        apiURL.searchParams.set("apikey", apiKey);

        const priceURL = new URL("https://api.twelvedata.com/price");
        priceURL.searchParams.set("symbol", symbol);
        priceURL.searchParams.set("apikey", apiKey);

        const [response, priceResponse] = await Promise.all([
            fetch(apiURL.toString(), {
                headers: { Accept: "application/json" },
                cache: "no-store"
            }),
            includePrice
                ? fetch(priceURL.toString(), {
                    headers: { Accept: "application/json" },
                    cache: "no-store"
                }).catch(() => null)
                : Promise.resolve(null)
        ]);

        const result = await response.json();

        if (!response.ok || result.status === "error" || !Array.isArray(result.values)) {
            return json({
                error: result.message || "Twelve Data candle request failed",
                retryable: true
            }, 502);
        }

        let livePrice = null;
        if (includePrice && priceResponse && priceResponse.ok) {
            try {
                const priceData = await priceResponse.json();
                const value = Number(priceData.price);
                if (Number.isFinite(value) && value > 0) {
                    livePrice = value;
                }
            } catch {
                livePrice = null;
            }
        }

        const serverTime = Date.now();

        function parseUTC(value) {
            if (typeof value !== "string") return NaN;
            const normalized = value.trim().replace(" ", "T");
            const hasTimezone = /Z$|[+-]\d{2}:\d{2}$/.test(normalized);
            return Date.parse(hasTimezone ? normalized : normalized + "Z");
        }

        // Sirf wahi 1-min candles lo jinke poore 60 seconds complete ho chuke hon.
        const oneMinuteCandles = result.values
            .map(item => ({
                time: parseUTC(item.datetime),
                open: Number(item.open),
                high: Number(item.high),
                low: Number(item.low),
                close: Number(item.close)
            }))
            .filter(c =>
                Number.isFinite(c.time) &&
                [c.open, c.high, c.low, c.close].every(Number.isFinite) &&
                c.time % 60000 === 0 &&
                c.time + 60000 <= serverTime &&
                c.high >= c.low &&
                c.high >= Math.max(c.open, c.close) &&
                c.low <= Math.min(c.open, c.close)
            )
            .sort((a, b) => a.time - b.time);

        const minuteMap = new Map(oneMinuteCandles.map(c => [c.time, c]));
        const twoMinuteCandles = [];

        for (const first of oneMinuteCandles) {
            const bucketStart = Math.floor(first.time / 120000) * 120000;
            if (first.time !== bucketStart) continue;
            const second = minuteMap.get(bucketStart + 60000);
            if (!second) continue;

            twoMinuteCandles.push({
                time: bucketStart,
                closeTime: bucketStart + 120000,
                open: first.open,
                high: Math.max(first.high, second.high),
                low: Math.min(first.low, second.low),
                close: second.close
            });
        }

        const candles = twoMinuteCandles.slice(-100);

        if (candles.length < 30) {
            return json({
                error: "Not enough candle history",
                retryable: true,
                availableCandles: candles.length
            }, 409);
        }

        const latest = candles[candles.length - 1];
        const exactMatch = Number.isFinite(expectedClose) && expectedClose > 0
            ? candles.some(c => c.closeTime === expectedClose)
            : false;

        return json({
            success: true,
            symbol,
            expectedClose: Number.isFinite(expectedClose) ? expectedClose : null,
            exactMatch,
            latestCloseTime: latest?.closeTime ?? null,
            closePrice: latest?.close ?? null,
            livePrice,
            serverTime,
            candles
        });
    } catch (error) {
        return json({
            error: error?.message || "Market server error",
            retryable: true
        }, 500);
    }
};
```
