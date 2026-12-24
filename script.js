```javascript
"use strict";

/* =========================================
   TRADER AI BOT - 2 MINUTE SIGNAL SYSTEM
   - Click window: last 2-5s (55s-58s of 2-min candle)
   - Analysis starts at 59s (expectedClose - 1000ms)
   - Closed candle fetch at :01.5 (3 attempts, 1500ms gap, no stale fallback)
   - 7 indicators (1-min thresholds + Stochastic, CCI, Supertrend)
   - Min 5/7 same direction + compulsory ADX (22, DI diff >= 2)
   - No NEUTRAL label; only conflicting indicator names shown on signal
========================================= */

const signalBox = document.getElementById("signal");
const reasonBox = document.getElementById("reason");
const livePriceBox = document.getElementById("livePrice");
const candlePriceBox = document.getElementById("candlePrice");
const timerBox = document.getElementById("timer");
const getSignalBtn = document.getElementById("getSignal");
const conflictPanel = document.getElementById("conflictPanel");
const conflictsBox = document.getElementById("indicatorConflicts");

const MAX_ATTEMPTS = 3;
const RETRY_DELAY = 1500;
const TIMEFRAME_MS = 120000;
const ANALYSIS_START_OFFSET_MS = 1000;
const POST_CLOSE_SETTLE_MS = 1500;

let tradeInterval = null;
let busy = false;

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function formatPrice(price, symbol) {
    const digits = /JPY/i.test(String(symbol)) ? 3 : 5;
    return Number(price).toFixed(digits);
}

function showSignal(text, cssClass, reason = "") {
    if (signalBox) {
        signalBox.textContent = text;
        signalBox.className = cssClass;
    }
    if (reasonBox) {
        reasonBox.textContent = reason;
    }
}

function setTimer(seconds) {
    clearInterval(tradeInterval);

    let remaining = seconds;

    function update() {
        const min = Math.floor(remaining / 60);
        const sec = remaining % 60;

        if (timerBox) {
            timerBox.textContent =
                String(min).padStart(2, "0") + ":" +
                String(sec).padStart(2, "0");
        }

        if (remaining <= 0) {
            clearInterval(tradeInterval);
            tradeInterval = null;
            if (getSignalBtn) getSignalBtn.disabled = false;
            return;
        }

        remaining--;
    }

    update();
    tradeInterval = setInterval(update, 1000);
}

function startTradeTimer() {
    if (getSignalBtn) getSignalBtn.disabled = true;
    setTimer(120);
}

function resetDisplay() {
    if (livePriceBox) livePriceBox.textContent = "--";
    if (candlePriceBox) candlePriceBox.textContent = "--";
    if (conflictsBox) conflictsBox.textContent = "";
    if (conflictPanel) conflictPanel.hidden = true;
    if (timerBox) timerBox.textContent = "00:00";
}

/* =========================================
   TIME CONTROL (1-min bot jaisa flow)
========================================= */

function getNextBoundary(now = Date.now()) {
    return Math.ceil(now / TIMEFRAME_MS) * TIMEFRAME_MS;
}

async function waitForAnalysisTime(expectedClose) {
    const analysisStartTime = expectedClose - ANALYSIS_START_OFFSET_MS;

    await sleep(Math.max(0, analysisStartTime - Date.now()));

    showSignal("ANALYSIS...", "analysis", "Closed candle confirm hone ka wait...");

    const fetchTime = expectedClose + POST_CLOSE_SETTLE_MS;
    await sleep(Math.max(0, fetchTime - Date.now()));
}

/* =========================================
   MARKET DATA - 3 ATTEMPTS, NO STALE FALLBACK
========================================= */

async function getMarketData(symbol, expectedClose) {
    const marketUrl =
        `/.netlify/functions/market?symbol=${encodeURIComponent(symbol)}` +
        `&includePrice=1&expectedClose=${expectedClose}&_=${Date.now()}`;

    let lastError = "Nayi closed candle abhi data source par update nahi hui. Agli candle par dobara try karein.";

    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
        showSignal(
            "ANALYSIS...",
            "analysis",
            `Closed candle check ho rahi hai... (${attempt}/${MAX_ATTEMPTS})`
        );

        const response = await fetch(marketUrl, { cache: "no-store" });

        let data;
        try {
            data = await response.json();
        } catch {
            throw new Error("Market data response sahi format mein nahi mila.");
        }

        if (!response.ok || !Array.isArray(data.candles)) {
            lastError = data.error || `Market error (${response.status})`;
            if (attempt < MAX_ATTEMPTS) {
                await sleep(RETRY_DELAY);
                continue;
            }
            throw new Error(lastError);
        }

        const fetchedAt = Number.isFinite(data.serverTime)
            ? data.serverTime
            : Date.now();

        const candles = data.candles
            .map(c => ({
                time: Number(c.time ?? c.timestamp ?? c.openTime ?? 0),
                closeTime: Number(c.closeTime ?? 0),
                open: Number(c.open),
                high: Number(c.high),
                low: Number(c.low),
                close: Number(c.close)
            }))
            .filter(c =>
                Number.isFinite(c.time) &&
                Number.isFinite(c.open) &&
                Number.isFinite(c.high) &&
                Number.isFinite(c.low) &&
                Number.isFinite(c.close) &&
                c.high >= c.low &&
                (c.closeTime ? c.closeTime <= fetchedAt : c.time + TIMEFRAME_MS <= fetchedAt)
            )
            .sort((a, b) => a.time - b.time);

        const uniqueCandles = candles.filter(
            (c, index, arr) => index === 0 || c.time !== arr[index - 1].time
        );

        if (uniqueCandles.length < 30) {
            lastError = "Analysis ke liye closed candle data kam hai.";
            if (attempt < MAX_ATTEMPTS) {
                await sleep(RETRY_DELAY);
                continue;
            }
            throw new Error(lastError);
        }

        const lastClosed = uniqueCandles[uniqueCandles.length - 1];
        const expectedClosedTime = Math.floor(fetchedAt / TIMEFRAME_MS) * TIMEFRAME_MS;

        const hasExactClose =
            data.exactMatch === true ||
            Math.abs(lastClosed.closeTime - expectedClosedTime) <= 1000 ||
            Math.abs(lastClosed.closeTime - expectedClose) <= 1000;

        if (hasExactClose) {
            const livePrice =
                data.livePrice !== null && Number.isFinite(Number(data.livePrice))
                    ? Number(data.livePrice)
                    : null;

            return {
                candles: uniqueCandles,
                closePrice: lastClosed.close,
                livePrice
            };
        }

        if (attempt < MAX_ATTEMPTS) {
            await sleep(RETRY_DELAY);
        }
    }

    throw new Error(lastError);
}

/* =========================================
   INDICATOR CALCULATIONS
========================================= */

function ema(values, period) {
    if (values.length < period) return null;

    const multiplier = 2 / (period + 1);
    let result = values.slice(0, period).reduce((a, b) => a + b, 0) / period;

    for (let i = period; i < values.length; i++) {
        result = (values[i] - result) * multiplier + result;
    }
    return result;
}

function rsi(values, period = 14) {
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
        avgGain = (avgGain * (period - 1) + Math.max(change, 0)) / period;
        avgLoss = (avgLoss * (period - 1) + Math.max(-change, 0)) / period;
    }

    if (avgGain === 0 && avgLoss === 0) return 50;
    if (avgLoss === 0) return 100;

    const rs = avgGain / avgLoss;
    return 100 - 100 / (1 + rs);
}

function bollinger(values, period = 20, multiplier = 2) {
    if (values.length < period) return null;

    const slice = values.slice(-period);
    const middle = slice.reduce((a, b) => a + b, 0) / period;
    const variance = slice.reduce((sum, v) => sum + Math.pow(v - middle, 2), 0) / period;
    const deviation = Math.sqrt(variance);

    return {
        middle,
        upper: middle + multiplier * deviation,
        lower: middle - multiplier * deviation
    };
}

function stochastic(candles, period = 14, smooth = 3) {
    if (candles.length < period + smooth - 1) return null;

    const kValues = [];
    for (let i = period - 1; i < candles.length; i++) {
        const part = candles.slice(i - period + 1, i + 1);
        const highest = Math.max(...part.map(c => c.high));
        const lowest = Math.min(...part.map(c => c.low));
        const close = candles[i].close;
        const k = highest === lowest ? 50 : ((close - lowest) / (highest - lowest)) * 100;
        kValues.push(k);
    }

    const k = kValues[kValues.length - 1];
    const d = kValues.slice(-smooth).reduce((a, b) => a + b, 0) / smooth;
    return { k, d };
}

function cci(candles, period = 20) {
    if (candles.length < period) return null;

    const typical = candles.map(c => (c.high + c.low + c.close) / 3);
    const values = typical.slice(-period);
    const mean = values.reduce((a, b) => a + b, 0) / period;
    const deviation = values.reduce((sum, v) => sum + Math.abs(v - mean), 0) / period;

    if (deviation === 0) return 0;
    return (typical[typical.length - 1] - mean) / (0.015 * deviation);
}

function calculateATR(candles, period = 14) {
    if (candles.length < period + 1) return [];

    const tr = [];
    for (let i = 1; i < candles.length; i++) {
        const current = candles[i];
        const previous = candles[i - 1];
        tr.push(Math.max(
            current.high - current.low,
            Math.abs(current.high - previous.close),
            Math.abs(current.low - previous.close)
        ));
    }

    const result = [];
    let currentATR = tr.slice(0, period).reduce((a, b) => a + b, 0) / period;
    result.push(currentATR);

    for (let i = period; i < tr.length; i++) {
        currentATR = ((currentATR * (period - 1)) + tr[i]) / period;
        result.push(currentATR);
    }
    return result;
}

// 1-min bot ke exact ADX calculation (off-by-one bug fixed).
function adxIndicator(candles, period = 14) {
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
        plusDM.push(upMove > downMove && upMove > 0 ? upMove : 0);
        minusDM.push(downMove > upMove && downMove > 0 ? downMove : 0);
    }

    let smTR = tr.slice(0, period).reduce((a, b) => a + b, 0);
    let smPlus = plusDM.slice(0, period).reduce((a, b) => a + b, 0);
    let smMinus = minusDM.slice(0, period).reduce((a, b) => a + b, 0);

    const dxValues = [];
    let plusDI = 0;
    let minusDI = 0;

    for (let i = period - 1; i < tr.length; i++) {
        if (i >= period) {
            smTR = smTR - smTR / period + tr[i];
            smPlus = smPlus - smPlus / period + plusDM[i];
            smMinus = smMinus - smMinus / period + minusDM[i];
        }

        plusDI = smTR === 0 ? 0 : (100 * smPlus) / smTR;
        minusDI = smTR === 0 ? 0 : (100 * smMinus) / smTR;

        const total = plusDI + minusDI;
        dxValues.push(total === 0 ? 0 : (100 * Math.abs(plusDI - minusDI)) / total);
    }

    if (dxValues.length < period) return null;

    let adxValue = dxValues.slice(0, period).reduce((a, b) => a + b, 0) / period;
    for (let i = period; i < dxValues.length; i++) {
        adxValue = ((adxValue * (period - 1)) + dxValues[i]) / period;
    }

    return { adx: adxValue, plusDI, minusDI };
}

function supertrend(candles, period = 10, multiplier = 3) {
    if (candles.length < period + 2) return null;

    const atrValues = calculateATR(candles, period);
    if (!atrValues.length) return null;

    let upperBand = 0;
    let lowerBand = 0;
    let direction = 1;
    const offset = period;

    for (let i = offset; i < candles.length; i++) {
        const candle = candles[i];
        const atr = atrValues[Math.min(i - offset, atrValues.length - 1)];
        if (!Number.isFinite(atr)) continue;

        const midpoint = (candle.high + candle.low) / 2;
        const basicUpper = midpoint + multiplier * atr;
        const basicLower = midpoint - multiplier * atr;

        if (i === offset) {
            upperBand = basicUpper;
            lowerBand = basicLower;
            direction = candle.close >= midpoint ? 1 : -1;
            continue;
        }

        const previousClose = candles[i - 1].close;
        upperBand = basicUpper < upperBand || previousClose > upperBand ? basicUpper : upperBand;
        lowerBand = basicLower > lowerBand || previousClose < lowerBand ? basicLower : lowerBand;

        if (direction === 1 && candle.close < lowerBand) direction = -1;
        else if (direction === -1 && candle.close > upperBand) direction = 1;
    }

    return direction;
}

/* =========================================
   SEVEN INDICATOR VOTES
   - Exact thresholds match hone par hi UP/DOWN vote count hoga
   - Compulsory: sirf ADX (adx >= 22 aur DI diff >= 2)
========================================= */

function getIndicatorVotes(candles) {
    const closes = candles.map(c => c.close);
    const last = closes[closes.length - 1];

    const ema9 = ema(closes, 9);
    const ema20 = ema(closes, 20);
    const rsiValue = rsi(closes, 14);
    const bb = bollinger(closes, 20, 2);
    const adx = adxIndicator(candles, 14);
    const stoch = stochastic(candles, 14, 3);
    const cciValue = cci(candles, 20);
    const supertrendDirection = supertrend(candles, 10, 3);

    if (
        [ema9, ema20, rsiValue, cciValue, supertrendDirection].some(
            v => v === null || !Number.isFinite(v)
        ) || !bb || !adx || !stoch
    ) {
        throw new Error("Indicators calculate nahi ho paaye.");
    }

    const votes = {
        EMA: ema9 > ema20 ? "UP" : ema9 < ema20 ? "DOWN" : null,
        RSI: rsiValue >= 52 ? "UP" : rsiValue <= 48 ? "DOWN" : null,
        BB: last > bb.middle && last < bb.upper ? "UP" :
            last < bb.middle && last > bb.lower ? "DOWN" : null,
        ADX: adx.adx >= 22 && adx.plusDI >= adx.minusDI + 2 ? "UP" :
             adx.adx >= 22 && adx.minusDI >= adx.plusDI + 2 ? "DOWN" : null,
        Stochastic: stoch.k > stoch.d && stoch.k < 80 ? "UP" :
                    stoch.k < stoch.d && stoch.k > 20 ? "DOWN" : null,
        CCI: cciValue > 100 ? "UP" : cciValue < -100 ? "DOWN" : null,
        Supertrend: supertrendDirection === 1 ? "UP" : "DOWN"
    };

    const upVotes = Object.values(votes).filter(v => v === "UP").length;
    const downVotes = Object.values(votes).filter(v => v === "DOWN").length;

    let signal = "NO TRADE";
    if (upVotes >= 5 && votes.ADX === "UP") {
        signal = "UP";
    } else if (downVotes >= 5 && votes.ADX === "DOWN") {
        signal = "DOWN";
    }

    // Sirf wahi indicators jo final signal ke khilaaf (opposite direction) vote dein
    const againstIndicators = signal !== "NO TRADE"
        ? Object.entries(votes)
            .filter(([, vote]) => vote !== null && vote !== signal)
            .map(([name]) => name)
        : [];

    return {
        signal,
        votes,
        upVotes,
        downVotes,
        againstIndicators
    };
}

/* =========================================
   MAIN BUTTON
========================================= */

async function runSignal() {
    if (busy || tradeInterval) return;

    const assetEl = document.getElementById("asset");
    const symbol = assetEl ? String(assetEl.value || "").trim() : "EUR/USD";

    if (!symbol) {
        showSignal("NO TRADE", "wait", "Asset select nahi kiya gaya.");
        return;
    }

    busy = true;
    if (getSignalBtn) getSignalBtn.disabled = true;
    resetDisplay();

    try {
        const now = Date.now();
        const expectedClose = getNextBoundary(now);
        const remaining = expectedClose - now;

        if (remaining < 2000 || remaining > 5000) {
            const secLeft = Math.ceil(remaining / 1000);
            showSignal(
                "WAIT",
                "wait",
                `Candle close hone se 2-5s pehle (55-58s) dabayein. Abhi ${secLeft}s baaki hain.`
            );
            return;
        }

        await waitForAnalysisTime(expectedClose);

        const marketData = await getMarketData(symbol, expectedClose);

        if (candlePriceBox) {
            candlePriceBox.textContent = formatPrice(marketData.closePrice, symbol);
        }

        if (livePriceBox) {
            livePriceBox.textContent = Number.isFinite(marketData.livePrice)
                ? formatPrice(marketData.livePrice, symbol)
                : "Unavailable";
        }

        const result = getIndicatorVotes(marketData.candles);

        if (result.signal === "UP" || result.signal === "DOWN") {
            const count = result.signal === "UP" ? result.upVotes : result.downVotes;
            showSignal(
                result.signal,
                result.signal.toLowerCase(),
                `Confirmed: ${count}/7 | ADX sahmat`
            );

            if (result.againstIndicators.length && conflictPanel && conflictsBox) {
                conflictPanel.hidden = false;
                conflictsBox.textContent = result.againstIndicators.join(", ");
            }

            startTradeTimer();
        } else {
            showSignal(
                "NO TRADE",
                "wait",
                `UP: ${result.upVotes}/7 | DOWN: ${result.downVotes}/7 (5/7 + ADX zaroori)`
            );
        }
    } catch (error) {
        showSignal("WAIT", "wait", error.message || "Analysis fail ho gaya.");
    } finally {
        busy = false;
        if (!tradeInterval && getSignalBtn) {
            getSignalBtn.disabled = false;
        }
    }
}

if (getSignalBtn) {
    getSignalBtn.addEventListener("click", runSignal);
}

showSignal(
    "WAIT",
    "wait",
    "Candle close hone se 2-5s pehle (55-58s) GET SIGNAL dabayein."
);
```
