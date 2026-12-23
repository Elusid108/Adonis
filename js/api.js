import {
    geminiHeaders, withSafety, generateContentUrl, predictUrl,
    extractTextFromGenerateContent, extractImageFromResponse, IMAGEN_PERMISSIVE_PARAMS,
    GENERATE_CONTENT_TEXT_FALLBACKS, isInteractionsOnlyError, isStaleDatedPreview,
    isPredictImageModel, isSafetyErrorMessage, SAFETY_BLOCK
} from './gemini.js';

/**
 * Text generation with fallback. Tries `model`, then the stable fallbacks when Google says the
 * model is missing or Interactions-only. `onModelUsed(id)` fires when a fallback answered.
 */
export async function callText({ apiKey, model, payload, signal, onModelUsed, fetchImpl = fetch }) {
    if (!apiKey) throw new Error('API Key Required. Check Settings.');
    const queue = [];
    for (const id of [model, ...GENERATE_CONTENT_TEXT_FALLBACKS]) {
        if (id && !queue.includes(id)) queue.push(id);
    }
    let lastErr = null;
    for (const modelId of queue) {
        const response = await fetchImpl(generateContentUrl(modelId), {
            method: 'POST',
            headers: geminiHeaders(apiKey),
            body: JSON.stringify(withSafety(payload)),
            signal
        });
        const data = await response.json().catch(() => ({}));
        if (!response.ok) {
            if (response.status === 401 || response.status === 403) throw new Error('Unauthorized: Invalid API Key. Please check your settings.');
            const msg = data.error?.message || `Text Engine Error (${modelId}): ${response.status}`;
            lastErr = new Error(msg);
            if (isInteractionsOnlyError(msg) || isStaleDatedPreview(modelId) || response.status === 404) continue;
            throw lastErr;
        }
        if (modelId !== model && onModelUsed) onModelUsed(modelId);
        return extractTextFromGenerateContent(data);
    }
    throw lastErr || new Error('Text Engine Error: no usable generateContent model.');
}

/**
 * Image generation. Returns a data URL. `inputImageBase64` is a reference image; it is ignored for
 * :predict (Imagen) models, which cannot take one.
 */
export async function callImage({ apiKey, model, methods, promptText, inputImageBase64, inputImageMimeType, signal, fetchImpl = fetch }) {
    if (!apiKey) throw new Error('API Key Required. Check Settings.');
    let url;
    let payload;
    if (isPredictImageModel(model, methods)) {
        url = predictUrl(model);
        payload = { instances: [{ prompt: promptText }], parameters: { ...IMAGEN_PERMISSIVE_PARAMS } };
    } else {
        url = generateContentUrl(model);
        // The reference goes first so the text reads as instructions about it.
        const parts = [];
        if (inputImageBase64) parts.push({ inlineData: { mimeType: inputImageMimeType || 'image/png', data: inputImageBase64 } });
        parts.push({ text: promptText });
        payload = withSafety({
            contents: [{ parts }],
            generationConfig: { responseModalities: ['IMAGE'] }
        });
    }
    const response = await fetchImpl(url, {
        method: 'POST',
        headers: geminiHeaders(apiKey),
        body: JSON.stringify(payload),
        signal
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
        if (response.status === 401 || response.status === 403) throw new Error('Unauthorized: Invalid API Key.');
        const msg = data.error?.message || '';
        if (response.status === 400 && isSafetyErrorMessage(msg)) throw new Error(SAFETY_BLOCK);
        throw new Error(msg ? `Image error (${model}): ${msg}` : `Image error (${model}): HTTP ${response.status}`);
    }
    return `data:image/png;base64,${extractImageFromResponse(data)}`;
}
