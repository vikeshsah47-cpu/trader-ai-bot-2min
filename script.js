const signalBox = document.getElementById("signal");
const reasonBox = document.getElementById("reason");

const emaBox = document.getElementById("ema");
const rsiBox = document.getElementById("rsi");
const bbBox = document.getElementById("bb");
const adxBox = document.getElementById("adx");

const timerBox = document.getElementById("timer");
const getSignalButton = document.getElementById("getSignal");

let timer = null;
let requestRunning = false;
let cooldown = false;

const sleep = ms =>
    new Promise(resolve => setTimeout(resolve, ms));

function calculateEMA(values, period) {
    if (values.length < period) return null;

    const multiplier = 2 / (period + 1);

    let ema = values.slice(0, period)
        .reduce((a, b) => a + b, 0) / period;

    for (let i = period; i < values.length; i++) {
        ema = (values[i] - ema) * multiplier + ema;
    }

    return ema;
}

function calculateRSI(values, period = 14) {
    if (values.length <= period) return null;

    let gain = 0;
    let loss = 0;

    for (let i = 1; i <= period; i++) {
        const change = values[i] - values[i - 1];

        if (change > 0) gain += change;
        else loss -= change;
    }

    let avgGain = gain / period;
    let avgLoss = loss / period;

    for (let i = period + 1; i < values.length; i++) {
        const change = values[i] - values[i - 1];

        avgGain =
            (avgGain * (period - 1) + Math.max(change, 0)) / period;

        avgLoss =
            (avgLoss * (period - 1) + Math.max(-change, 0)) / period;
    }

    if (avgGain === 0 && avgLoss === 0) return 50;
    if (avgLoss === 0) return 100;

    return 100 - (100 / (1 + avgGain / avgLoss));
}

function calculateBB(values, period = 20, multiplier = 2) {
    if (values.length < period) return null;

    const recent = values.slice(-period);

    const middle =
        recent.reduce((a, b) => a + b, 0) / period;

    const variance = recent.reduce(
        (sum, value) => sum + Math.pow(value - middle, 2),
        0
    ) / period;

    const deviation = Math.sqrt(variance);

    return {
        middle,
        upper: middle + multiplier * deviation,
        lower: middle - multiplier * deviation
    };
}

// ADX CALCULATION
function calculateADX(candles, period = 14) {
    if (candles.length < period * 2 + 1) return null;

    const tr = [];
    const plusDM = [];
    const minusDM = [];

    for (let i = 1; i < candles.length; i++) {
        const current = candles[i];
        const previous = candles[i - 1];

        const upMove = current.high - previous.high;
        const downMove = previous.low - current.low;

        tr.push(Math.max(
            current.high - current.low,
            Math.abs(current.high - previous.close),
            Math.abs(current.low - previous.close)
        ));

        plusDM.push(
            upMove > downMove && upMove > 0 ? upMove : 0
        );

        minusDM.push(
            downMove > upMove && downMove > 0 ? downMove : 0
        );
    }

    let smTR = tr.slice(0, period)
        .reduce((a, b) => a + b, 0);

    let smPlus = plusDM.slice(0, period)
        .reduce((a, b) => a + b, 0);

    let smMinus = minusDM.slice(0, period)
        .reduce((a, b) => a + b, 0);

    const dxValues = [];

    for (let i = period - 1; i < tr.length; i++) {

        if (i >= period) {
            smTR = smTR - smTR / period + tr[i];
            smPlus = smPlus - smPlus / period + plusDM[i];
            smMinus = smMinus - smMinus / period + minusDM[i];
        }

        const plusDI = smTR ? 100 * smPlus / smTR : 0;
        const minusDI = smTR ? 100 * smMinus / smTR : 0;

        const denominator = plusDI + minusDI;

        dxValues.push(
            denominator
                ? 100 * Math.abs(plusDI - minusDI) / denominator
                : 0
        );
    }

    if (dxValues.length < period) return null;

    let adx = dxValues.slice(0, period)
        .reduce((a, b) => a + b, 0) / period;

    for (let i = period; i < dxValues.length; i++) {
        adx = (
            adx * (period - 1) + dxValues[i]
        ) / period;
    }

    return adx;
}

// BIQUOTE MARKET DATA
// Live price + completed candles from same provider
async function getMarketData() {

    const selectedSymbol =
        document.getElementById("asset").value.trim();

    const symbol = selectedSymbol.replace("/", "").toUpperCase();

    const baseUrl = "https://biquote.io/api/";

    const [candleResponse, priceResponse] = await Promise.all([

        fetch(
            baseUrl + encodeURIComponent(symbol) +
            "/ohlc?interval=1m&limit=100",
            { cache: "no-store" }
        ),

        fetch(
            baseUrl + encodeURIComponent(symbol) +
            "?allowStale=false",
            { cache: "no-store" }
        )
    ]);

    if (!candleResponse.ok) {
        throw new Error(
            "Biquote candle data error: HTTP " +
            candleResponse.status
        );
    }

    if (!priceResponse.ok) {
        throw new Error(
            "Biquote live price error: HTTP " +
            priceResponse.status
        );
    }

    const candleData = await candleResponse.json();
    const priceData = await priceResponse.json();

    if (!Array.isArray(candleData.bars)) {
        throw new Error("Biquote candle format invalid hai.");
    }

    const livePrice = Number(priceData.mid);
    const quoteAge = Number(priceData.quoteAgeSeconds);

    if (!Number.isFinite(livePrice)) {
        throw new Error("Live price available nahi hai.");
    }

    if (
        priceData.marketState !== "open" ||
        priceData.stale === true ||
        !Number.isFinite(quoteAge) ||
        quoteAge > 4
    ) {
        throw new Error(
            "Live quote fresh nahi hai. Signal nahi diya gaya."
        );
    }

    const allCandles = candleData.bars
        .map(c => ({
            time: Date.parse(c.openTime),
            datetime: c.openTime,
            open: Number(c.open),
            high: Number(c.high),
            low: Number(c.low),
            close: Number(c.close),
            isOpen: c.isOpen === true
        }))
        .filter(c =>
            Number.isFinite(c.time) &&
            Number.isFinite(c.open) &&
            Number.isFinite(c.high) &&
            Number.isFinite(c.low) &&
            Number.isFinite(c.close)
        )
        .sort((a, b) => a.time - b.time);

    if (allCandles.length === 0) {
        throw new Error("Candle data empty hai.");
    }

    const closedCandles =
        allCandles.filter(c => !c.isOpen);

    const openCandle =
        allCandles.find(c => c.isOpen);

    if (closedCandles.length < 50) {
        throw new Error("50 completed candles nahi mili.");
    }

    if (!openCandle) {
        throw new Error("Current running candle nahi mili.");
    }

    const candleAge = Math.floor(
        (Date.now() - openCandle.time) / 1000
    );

    if (candleAge < 0 || candleAge > 120) {
        throw new Error(
            "Candle timestamp purana hai. Signal roka gaya."
        );
    }

    return {
        latestCandle: openCandle,
        closedCandles,
        livePrice,
        quoteAge
    };
}

// CLEAR INDICATOR VALUES
function clearIndicatorValues() {
    emaBox.innerText = "--";
    rsiBox.innerText = "--";
    bbBox.innerText = "--";
    adxBox.innerText = "--";
}

// 60 SECOND TRADE TIMER
function startTradeTimer() {

    clearInterval(timer);

    cooldown = true;
    getSignalButton.disabled = true;

    let seconds = 60;

    function updateTimer() {

        timerBox.innerText =
            Math.floor(seconds / 60) + ":" +
            String(seconds % 60).padStart(2, "0");

        if (seconds <= 0) {

            clearInterval(timer);
            timer = null;

            clearIndicatorValues();

            signalBox.innerText = "WAIT";
            signalBox.className = "signal wait";

            reasonBox.innerText =
                "60 seconds complete. Ready for next signal.";

            timerBox.innerText = "00:00";

            cooldown = false;
            getSignalButton.disabled = false;

            return;
        }

        seconds--;
    }

    updateTimer();

    timer = setInterval(updateTimer, 1000);
}

// SIGNAL ANALYSIS
async function analyzeMarket() {

    if (requestRunning || cooldown) return;

    requestRunning = true;
    getSignalButton.disabled = true;

    signalBox.innerText = "WAIT";
    signalBox.className = "signal wait";

    reasonBox.innerText = "Fetching live market data...";

    clearIndicatorValues();

    try {

        // ONLY ONE API DATA REQUEST
        const marketData = await getMarketData();

        const candles = marketData.closedCandles;
        const latest = marketData.latestCandle;

        const closes = candles.map(c => c.close);
        const last = candles[candles.length - 1];

        const ema9 = calculateEMA(closes, 9);
        const ema20 = calculateEMA(closes, 20);
        const rsi = calculateRSI(closes, 14);
        const bb = calculateBB(closes, 20, 2);
        const adx = calculateADX(candles, 14);

        if (
            [ema9, ema20, rsi, adx].some(v => v === null) ||
            !bb
        ) {
            throw new Error(
                "Indicators calculate nahi ho paaye."
            );
        }

        // INDICATOR DISPLAY
        emaBox.innerText =
            ema9.toFixed(5) + " / " + ema20.toFixed(5);

        rsiBox.innerText = rsi.toFixed(1);

        bbBox.innerText =
            "L " + bb.lower.toFixed(5) +
            " / U " + bb.upper.toFixed(5);

        adxBox.innerText = adx.toFixed(1);

        // UP CONDITIONS - UNCHANGED
        const bullish =
            ema9 > ema20 &&
            rsi > 50 &&
            adx >= 20 &&
            last.close > bb.middle &&
            last.close < bb.upper;

        // DOWN CONDITIONS - UNCHANGED
        const bearish =
            ema9 < ema20 &&
            rsi < 50 &&
            adx >= 20 &&
            last.close < bb.middle &&
            last.close > bb.lower;

        let signal = "NO TRADE";

        let reason =
            "Chaaron indicators ki conditions match nahi hui.";

        if (bullish) {

            signal = "UP";

            reason =
                "EMA, RSI, Bollinger aur ADX bullish confirmation de rahe hain.";

        } else if (bearish) {

            signal = "DOWN";

            reason =
                "EMA, RSI, Bollinger aur ADX bearish confirmation de rahe hain.";
        }

        signalBox.innerText = signal;

        signalBox.className =
            "signal " +
            (signal === "NO TRADE"
                ? "wait"
                : signal.toLowerCase());

        // CANDLE TIMES (UTC TO INDIA LOCAL TIME)
        const latestTime = new Date(latest.time)
            .toLocaleTimeString("en-IN", {
                timeZone: "Asia/Kolkata",
                hour: "2-digit",
                minute: "2-digit",
                second: "2-digit",
                hour12: false
            });

        const closedTime = new Date(last.time)
            .toLocaleTimeString("en-IN", {
                timeZone: "Asia/Kolkata",
                hour: "2-digit",
                minute: "2-digit",
                second: "2-digit",
                hour12: false
            });

        const candleAge = Math.floor(
            (Date.now() - latest.time) / 1000
        );

        const livePriceText =
            marketData.livePrice.toFixed(5);

        reasonBox.innerText =
            reason +
            " | Live Price: " + livePriceText +
            " | Latest Candle: " +
            latest.close.toFixed(5) +
            " (" + latestTime + ")" +
            " | Signal Candle: " +
            last.close.toFixed(5) +
            " (" + closedTime + ")" +
            " | Candle Age: " + candleAge + " sec" +
            " | Quote Age: " +
            marketData.quoteAge + " sec";

        // TIMER ONLY WHEN UP OR DOWN
        if (signal === "UP" || signal === "DOWN") {
            startTradeTimer();
        }

    } catch (error) {

        signalBox.innerText = "WAIT";
        signalBox.className = "signal wait";

        reasonBox.innerText =
            "Data error: " + error.message;

    } finally {

        requestRunning = false;

        if (!cooldown) {
            getSignalButton.disabled = false;
        }
    }
}
