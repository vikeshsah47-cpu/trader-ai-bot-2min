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

        const apiURL = new URL("https://api.twelvedata.com/price");
        apiURL.searchParams.set("symbol", symbol);
        apiURL.searchParams.set("apikey", apiKey);

        const response = await fetch(apiURL.toString(), {
            headers: { Accept: "application/json" },
            cache: "no-store"
        });

        const result = await response.json();
        const price = Number(result.price);

        if (
            !response.ok ||
            result.status === "error" ||
            !Number.isFinite(price) ||
            price <= 0
        ) {
            return json({
                error: result.message || "Live price unavailable"
            }, 502);
        }

        return json({ success: true, symbol, price });
    } catch (error) {
        return json({
            error: error?.message || "Price server error"
        }, 500);
    }
};
