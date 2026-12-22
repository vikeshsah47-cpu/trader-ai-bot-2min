
"use strict";

/* =========================================
   TRADER AI BOT - 2 MINUTE SIGNAL SYSTEM
   Maximum 6 market-data attempts
========================================= */

const signalBox = document.getElementById("signal");
const reasonBox = document.getElementById("reason");
const livePriceBox = document.getElementById("livePrice");
const candlePriceBox = document.getElementById("candlePrice");
const timerBox = document.getElementById("timer");
const getSignalBtn = document.getElementById("getSignal");
const conflictPanel = document.getElementById("conflictPanel");
const conflictsBox = document.getElementById("indicatorConflicts");

const MAX_ATTEMPTS = 6;
const RETRY_DELAY = 1200;
const TIMEFRAME_MS = 120000;
const ANALYSIS_DELAY = 3500;

let tradeInterval = null;
let busy = false;

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function formatPrice(price, symbol) {
    const digits = symbol.includes("JPY") ? 3 : 5;
    return Number(price).toFixed(digits);
}

function showSignal(text, cssClass, reason = "") {
    signalBox.textContent = text;
    signalBox.className = cssClass;
    reasonBox.textContent = reason;
}

function setTimer(seconds) {
    clearInterval(tradeInterval);

    let remaining = seconds;

    function update() {
        const min = Math.floor(remaining / 60);
        const sec = remaining % 60;

        timerBox.textContent =
            String(min).padStart(2, "0") + ":" +
            String(sec).padStart(2, "0");

        if (remaining <= 0) {
            clearInterval(tradeInterval);
            tradeInterval = null;
            getSignalBtn.disabled = false;
            return;
        }

        remaining--;
    }

    update();
    tradeInterval = setInterval(update, 1000);
}

function startTradeTimer() {
    getSignalBtn.disabled = true;
    setTimer(120);
}

function resetDisplay() {
    livePriceBox.textContent = "--";
    candlePriceBox.textContent = "--";
    conflictsBox.innerHTML = "";
    conflictPanel.hidden = true;
    timerBox.textContent = "00:00";
}

/* =========================================
   TIME CONTROL
========================================= */

function getNextBoundary() {
    const now = Date.now();
    return Math.ceil(now / TIMEFRAME_MS) * TIMEFRAME_MS;
}

async function waitForAnalysisTime(expectedClose) {
    while (Date.now() < expectedClose) {
        showSignal("WAIT", "wait", "Waiting for the 2-minute candle to close...");
        await sleep(150);
    }

    showSignal("ANALYSIS", "analysis", "Checking fresh market data...");
    await sleep(ANALYSIS_DELAY);
}

/* =========================================
   MARKET DATA - MAXIMUM 6 ATTEMPTS
========================================= */

async function getMarketData(symbol, expectedClose) {
    let lastError = "Fresh candle data not available";

    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
        try {
            reasonBox.textContent =
                `Checking market data... Attempt ${attempt}/${MAX_ATTEMPTS}`;

            const url =
                `/.netlify/functions/market?symbol=${encodeURIComponent(symbol)}` +
                `&expectedClose=${expectedClose}&_=${Date.now()}`;

            const response = await fetch(url, {
                cache: "no-store"
            });

            let data;

            try {
                data = await response.json();
            } catch {
                throw new Error("Market server returned invalid data");
            }

            if (!response.ok) {
                lastError = data.error || `Market request failed (${response.status})`;
                if (attempt < MAX_ATTEMPTS) {
                    await sleep(RETRY_DELAY);
                    continue;
                }
                break;
            }

            if (!Array.isArray(data.candles)) {
                throw new Error("Candle data missing");
            }

            const candles = data.candles
                .map(c => ({
                    time: Number(c.time),
                    closeTime: Number(c.closeTime),
                    open: Number(c.open),
                    high: Number(c.high),
                    low: Number(c.low),
                    close: Number(c.close)
                }))
                .filter(c =>
                    Number.isFinite(c.time) &&
                    Number.isFinite(c.closeTime) &&
                    Number.isFinite(c.open) &&
                    Number.isFinite(c.high) &&
                    Number.isFinite(c.low) &&
                    Number.isFinite(c.close) &&
                    c.high >= c.low &&
                    c.closeTime === c.time + TIMEFRAME_MS &&
                    c.high >= Math.max(c.open, c.close) &&
                    c.low <= Math.min(c.open, c.close)
                )
                .sort((a, b) => a.time - b.time);

            const exactCandle = candles.find(
                c => c.closeTime === expectedClose
            );

            if (!exactCandle) {
                lastError = "Expected 2-minute candle is not updated yet";
                if (attempt < MAX_ATTEMPTS) {
                    await sleep(RETRY_DELAY);
                    continue;
                }
                break;
            }

            const uniqueCandles = candles.filter(
                (c, index, arr) =>
                    index === 0 || c.time !== arr[index - 1].time
            );

            if (uniqueCandles.length < 50) {
                lastError = "Not enough candle history for indicators";
                if (attempt < MAX_ATTEMPTS) {
                    await sleep(RETRY_DELAY);
                    continue;
                }
                break;
            }

            const latest = uniqueCandles[uniqueCandles.length - 1];

            if (
                latest.closeTime !== expectedClose ||
                latest.time !== expectedClose - TIMEFRAME_MS
            ) {
                lastError = "Latest candle time does not match expected close";
                if (attempt < MAX_ATTEMPTS) {
                    await sleep(RETRY_DELAY);
                    continue;
                }
                break;
            }

            return {
                candles: uniqueCandles,
                closePrice: latest.close
            };

        } catch (error) {
            lastError = error.message || "Market data error";

            if (attempt < MAX_ATTEMPTS) {
                await sleep(RETRY_DELAY);
            }
        }
    }

    throw new Error(lastError);
}

/* =========================================
   LIVE PRICE - REQUEST AFTER VALID CANDLE
========================================= */

async function getLivePrice(symbol) {
    const response = await fetch(
        `/.netlify/functions/price?symbol=${encodeURIComponent(symbol)}&_=${Date.now()}`,
        { cache: "no-store" }
    );

    let data;

    try {
        data = await response.json();
    } catch {
        throw new Error("Live price response is invalid");
    }

    const price = Number(data.price);

    if (!response.ok || !Number.isFinite(price) || price <= 0) {
        throw new Error(data.error || "Live price unavailable");
    }

    return price;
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

    if (avgLoss === 0) return 100;

    const rs = avgGain / avgLoss;
    return 100 - 100 / (1 + rs);
}

function bollinger(values, period = 20, multiplier = 2) {
    if (values.length < period) return null;

    const slice = values.slice(-period);
    const middle = slice.reduce((a, b) => a + b, 0) / period;

    const variance = slice.reduce(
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

function stochastic(candles, period = 14, smooth = 3) {
    if (candles.length < period + smooth - 1) return null;

    const kValues = [];

    for (let i = period - 1; i < candles.length; i++) {
        const part = candles.slice(i - period + 1, i + 1);
        const highest = Math.max(...part.map(c => c.high));
        const lowest = Math.min(...part.map(c => c.low));
        const close = candles[i].close;

        const k = highest === lowest
            ? 50
            : ((close - lowest) / (highest - lowest)) * 100;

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

    const deviation = values.reduce(
        (sum, value) => sum + Math.abs(value - mean),
        0
    ) / period;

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

    for (let i = period; i < tr.length; i++) {
        if (i > period) {
            smTR = smTR - smTR / period + tr[i];
            smPlus = smPlus - smPlus / period + plusDM[i];
            smMinus = smMinus - smMinus / period + minusDM[i];
        }

        plusDI = smTR === 0 ? 0 : 100 * smPlus / smTR;
        minusDI = smTR === 0 ? 0 : 100 * smMinus / smTR;

        const total = plusDI + minusDI;
        dxValues.push(total === 0 ? 0 :
            100 * Math.abs(plusDI - minusDI) / total);
    }

    if (dxValues.length < period) return null;

    let adxValue = dxValues.slice(0, period).reduce((a, b) => a + b, 0) / period;

    for (let i = period; i < dxValues.length; i++) {
        adxValue = ((adxValue * (period - 1)) + dxValues[i]) / period;
    }

    return {
        adx: adxValue,
        plusDI,
        minusDI
    };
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
        const atr = atrValues[i - offset];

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

        upperBand = basicUpper < upperBand || previousClose > upperBand
            ? basicUpper : upperBand;

        lowerBand = basicLower > lowerBand || previousClose < lowerBand
            ? basicLower : lowerBand;

        if (direction === 1 && candle.close < lowerBand) {
            direction = -1;
        } else if (direction === -1 && candle.close > upperBand) {
            direction = 1;
        }
    }

    return direction;
}

/* =========================================
   SEVEN INDICATOR VOTES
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
            value => value === null || !Number.isFinite(value)
        ) ||
        !bb || !adx || !stoch
    ) {
        throw new Error("Indicator calculation incomplete");
    }

    const votes = {
        EMA: ema9 > ema20 ? "UP" : ema9 < ema20 ? "DOWN" : "NEUTRAL",

        RSI: rsiValue >= 52 ? "UP" :
             rsiValue <= 48 ? "DOWN" : "NEUTRAL",

        BB: last > bb.middle && last <= bb.upper ? "UP" :
            last < bb.middle && last >= bb.lower ? "DOWN" : "NEUTRAL",

        ADX: "NEUTRAL",

        Stochastic: stoch.k > stoch.d && stoch.k < 80 ? "UP" :
                    stoch.k < stoch.d && stoch.k > 20 ? "DOWN" : "NEUTRAL",

        CCI: cciValue > 100 ? "UP" :
             cciValue < -100 ? "DOWN" : "NEUTRAL",

        Supertrend: supertrendDirection === 1 ? "UP" : "DOWN"
    };

    const diDifference = Math.abs(adx.plusDI - adx.minusDI);

    if (adx.adx >= 22 && diDifference >= 2) {
        votes.ADX = adx.plusDI > adx.minusDI ? "UP" : "DOWN";
    }

    const upVotes = Object.values(votes).filter(v => v === "UP").length;
    const downVotes = Object.values(votes).filter(v => v === "DOWN").length;

    const adxConfirmed =
        adx.adx >= 22 &&
        diDifference >= 2 &&
        votes.ADX !== "NEUTRAL";

    const supertrendConfirmed = votes.Supertrend !== "NEUTRAL";

    let signal = "NO TRADE";

    if (upVotes >= 5 && adxConfirmed &&
        votes.ADX === "UP" && supertrendConfirmed &&
        votes.Supertrend === "UP") {
        signal = "UP";
    } else if (downVotes >= 5 && adxConfirmed &&
        votes.ADX === "DOWN" && supertrendConfirmed &&
        votes.Supertrend === "DOWN") {
        signal = "DOWN";
    }

    const conflicts = Object.entries(votes)
        .filter(([name, vote]) =>
            signal !== "NO TRADE" &&
            vote !== signal &&
            vote !== "NEUTRAL"
        )
        .map(([name, vote]) => `${name}: ${vote}`);

    return {
        signal,
        votes,
        upVotes,
        downVotes,
        adx: adx.adx,
        plusDI: adx.plusDI,
        minusDI: adx.minusDI,
        conflicts
    };
}

/* =========================================
   MAIN BUTTON
========================================= */

async function runSignal() {
    if (busy || tradeInterval) return;

    busy = true;
    getSignalBtn.disabled = true;
    resetDisplay();

    const symbol = document.getElementById("asset").value;

    try {
        const now = Date.now();
        const expectedClose = getNextBoundary();

        const remaining = expectedClose - now;

        if (remaining < 2000 || remaining > 5000) {
            showSignal(
                "WAIT",
                "wait",
                "Press GET SIGNAL during the last 2–5 seconds before the 2-minute candle closes."
            );
            return;
        }

        showSignal("WAIT", "wait", "Waiting for the 2-minute candle to close...");

        await waitForAnalysisTime(expectedClose);

        let marketData;

        try {
            marketData = await getMarketData(symbol, expectedClose);
        } catch (error) {
            showSignal(
                "NO TRADE",
                "wait",
                `Fresh candle data not confirmed after ${MAX_ATTEMPTS} attempts. ${error.message}`
            );
            return;
        }

        candlePriceBox.textContent =
            formatPrice(marketData.closePrice, symbol);

        let livePrice;

        try {
            livePrice = await getLivePrice(symbol);
        } catch (error) {
            showSignal("NO TRADE", "wait", "Live price unavailable. No signal issued.");
            return;
        }

        livePriceBox.textContent = formatPrice(livePrice, symbol);

        const result = getIndicatorVotes(marketData.candles);

        if (result.signal === "UP") {
            showSignal(
                "UP",
                "up",
                `Confirmed: ${result.upVotes}/7 indicators. ADX and Supertrend confirmed.`
            );

            if (result.conflicts.length) {
                conflictPanel.hidden = false;
                conflictsBox.textContent = result.conflicts.join(" | ");
            }

            startTradeTimer();

        } else if (result.signal === "DOWN") {
            showSignal(
                "DOWN",
                "down",
                `Confirmed: ${result.downVotes}/7 indicators. ADX and Supertrend confirmed.`
            );

            if (result.conflicts.length) {
                conflictPanel.hidden = false;
                conflictsBox.textContent = result.conflicts.join(" | ");
            }

            startTradeTimer();

        } else {
            showSignal(
                "NO TRADE",
                "wait",
                `UP: ${result.upVotes}/7 | DOWN: ${result.downVotes}/7. Mandatory confirmations not satisfied or votes insufficient.`
            );
        }

    } catch (error) {
        showSignal("NO TRADE", "wait", error.message || "Analysis failed");
    } finally {
        busy = false;

        if (!tradeInterval) {
            getSignalBtn.disabled = false;
        }
    }
}

getSignalBtn.addEventListener("click", runSignal);

showSignal(
    "WAIT",
    "wait",
    "Press GET SIGNAL during the last 2–5 seconds before the 2-minute candle closes."
);
