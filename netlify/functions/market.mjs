
export default async (request) => {
    const headers = {
        "Content-Type": "application/json",
        "Cache-Control": "no-store, no-cache, must-revalidate",
        "Pragma": "no-cache"
    };

    const json = (data, status = 200) =>
        new Response(JSON.stringify(data), {
            status,
            headers
        });

    try {
        const url = new URL(request.url);

        const symbol = (url.searchParams.get("symbol") || "")
            .toUpperCase();

        const expectedClose = Number(
            url.searchParams.get("expectedClose")
        );

        const allowedPairs = [
            "AUD/USD",
            "EUR/USD",
            "GBP/USD",
            "USD/JPY",
            "USD/CAD",
            "USD/CHF",
            "EUR/GBP",
            "EUR/JPY",
            "GBP/JPY",
            "AUD/JPY"
        ];

        if (!allowedPairs.includes(symbol)) {
            return json({ error: "Invalid Forex pair" }, 400);
        }

        if (
            !Number.isFinite(expectedClose) ||
            expectedClose <= 0 ||
            expectedClose % 120000 !== 0
        ) {
            return json({ error: "Invalid expected candle close time" }, 400);
        }

        const apiKey = Deno.env.get("TWELVE_DATA_API_KEY");

        if (!apiKey) {
            return json({ error: "Twelve Data API key missing" }, 500);
        }

        const apiURL = new URL(
            "https://api.twelvedata.com/time_series"
        );

        apiURL.searchParams.set("symbol", symbol);
        apiURL.searchParams.set("interval", "1min");
        apiURL.searchParams.set("outputsize", "200");
        apiURL.searchParams.set("timezone", "UTC");
        apiURL.searchParams.set("apikey", apiKey);

        const response = await fetch(apiURL.toString(), {
            headers: {
                "Accept": "application/json"
            },
            cache: "no-store"
        });

        const result = await response.json();

        if (!response.ok || result.status === "error" || !Array.isArray(result.values)) {
            return json({
                error: result.message || "Twelve Data candle request failed",
                retryable: true
            }, 502);
        }

        function parseUTC(value) {
            if (typeof value !== "string") return NaN;

            const normalized = value.trim().replace(" ", "T");

            const hasTimezone =
                /Z$|[+-]\d{2}:\d{2}$/.test(normalized);

            return Date.parse(
                hasTimezone ? normalized : normalized + "Z"
            );
        }

        const oneMinuteCandles = result.values
            .map(item => {
                const time = parseUTC(item.datetime);

                return {
                    time,
                    open: Number(item.open),
                    high: Number(item.high),
                    low: Number(item.low),
                    close: Number(item.close)
                };
            })
            .filter(c =>
                Number.isFinite(c.time) &&
                Number.isFinite(c.open) &&
                Number.isFinite(c.high) &&
                Number.isFinite(c.low) &&
                Number.isFinite(c.close) &&
                c.time % 60000 === 0 &&
                c.high >= c.low &&
                c.high >= Math.max(c.open, c.close) &&
                c.low <= Math.min(c.open, c.close)
            )
            .sort((a, b) => a.time - b.time);

        const minuteMap = new Map();

        for (const candle of oneMinuteCandles) {
            minuteMap.set(candle.time, candle);
        }

        const twoMinuteCandles = [];

        for (const first of oneMinuteCandles) {
            const bucketStart =
                Math.floor(first.time / 120000) * 120000;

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

        const candles = twoMinuteCandles
            .sort((a, b) => a.time - b.time)
            .slice(-100);

        const exactCandle = candles.find(
            candle => candle.closeTime === expectedClose
        );

        if (!exactCandle) {
            return json({
                error: "Expected 2-minute candle is not updated yet",
                retryable: true,
                expectedClose
            }, 409);
        }

        if (candles.length < 50) {
            return json({
                error: "Not enough candle history",
                retryable: true
            }, 409);
        }

        return json({
            success: true,
            symbol,
            expectedClose,
            candles
        });

    } catch (error) {
        return json({
            error: error.message || "Market server error",
            retryable: true
        }, 500);
    }
};
