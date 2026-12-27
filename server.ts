/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import express from 'express';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { GoogleGenAI, Type, ThinkingLevel } from '@google/genai';
import dotenv from 'dotenv';

// Load environment variables
dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const port = 3000;

// Set up large payload limits for image uploads
app.use(express.json({ limit: '50mb' }));
app.use(express.urlencoded({ limit: '50mb', extended: true }));

function getGeminiClient(): GoogleGenAI | null {
  const key = process.env.GEMINI_API_KEY;
  if (!key) return null;
  return new GoogleGenAI({
    apiKey: key,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

function extractBase64Image(dataUrl: string): { mimeType: string; data: string } {
  const match = dataUrl.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/s);
  if (!match) {
    throw new Error('Invalid image format. Must be a valid Base64 Data URL.');
  }
  let mimeType = match[1].toLowerCase();
  if (mimeType === 'image/jpg') {
    mimeType = 'image/jpeg';
  }
  return { mimeType, data: match[2].trim() };
}

function parseGeminiJsonResponse<T = any>(rawText: string | undefined): T {
  if (!rawText || !rawText.trim()) {
    throw new Error('Empty response received from AI model.');
  }
  let cleaned = rawText.trim();
  const fenceMatch = cleaned.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  if (fenceMatch) {
    cleaned = fenceMatch[1].trim();
  }
  try {
    return JSON.parse(cleaned) as T;
  } catch {
    const firstBrace = cleaned.indexOf('{');
    const lastBrace = cleaned.lastIndexOf('}');
    if (firstBrace !== -1 && lastBrace > firstBrace) {
      return JSON.parse(cleaned.slice(firstBrace, lastBrace + 1)) as T;
    }
    throw new Error('AI returned an invalid JSON payload. Please try again.');
  }
}

function normalizeHexColor(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  let hex = value.trim().toLowerCase();
  if (!hex) return null;
  if (!hex.startsWith('#')) {
    hex = `#${hex}`;
  }
  if (/^#[0-9a-f]{3}$/.test(hex)) {
    hex = `#${hex[1]}${hex[1]}${hex[2]}${hex[2]}${hex[3]}${hex[3]}`;
  }
  return /^#[0-9a-f]{6}$/.test(hex) ? hex : null;
}

async function generateContentWithRetry(
  ai: GoogleGenAI,
  params: Parameters<GoogleGenAI['models']['generateContent']>[0],
  maxAttempts: number = 3
) {
  let lastError: any = null;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const response = await ai.models.generateContent(params);
      if (response.text && response.text.trim()) {
        return response;
      }
      const finishReason = response.candidates?.[0]?.finishReason;
      throw new Error(
        finishReason
          ? `AI response was empty (finish reason: ${finishReason}).`
          : 'AI returned an empty response.'
      );
    } catch (err: any) {
      lastError = err;
      const status = Number(err?.status ?? err?.code ?? 0);
      const msg = String(err?.message || '').toLowerCase();
      const isNonRetryable =
        status === 400 ||
        status === 401 ||
        status === 403 ||
        status === 404 ||
        msg.includes('api_key_invalid') ||
        msg.includes('permission_denied');

      if (isNonRetryable || attempt === maxAttempts) {
        break;
      }

      const backoffMs = 450 * Math.pow(2, attempt - 1);
      await new Promise((resolve) => setTimeout(resolve, backoffMs));
    }
  }
  throw lastError;
}

function mapGeminiErrorResponse(error: any, fallbackMessage: string): { status: number; message: string } {
  const rawMessage = String(error?.message || fallbackMessage);
  const rawStatus = Number(error?.status ?? error?.code ?? 0);
  const lower = rawMessage.toLowerCase();

  if (rawStatus === 403 || lower.includes('permission_denied') || lower.includes('api_key_invalid') || lower.includes('api key')) {
    return {
      status: 403,
      message: 'Gemini API key is missing or invalid. Please check GEMINI_API_KEY in the Settings > Secrets panel.',
    };
  }
  if (rawStatus === 429 || lower.includes('resource_exhausted') || lower.includes('quota')) {
    return {
      status: 429,
      message: 'Gemini API rate limit or quota exceeded. Please wait a moment or check your billing/quota in Settings > Secrets.',
    };
  }
  if (rawStatus === 400 || lower.includes('invalid image format')) {
    return { status: 400, message: rawMessage };
  }
  return { status: 500, message: rawMessage || fallbackMessage };
}

/**
 * AI Painting Coach Endpoint
 */
app.post('/api/coach', async (req, res) => {
  try {
    const ai = getGeminiClient();
    if (!ai) {
      return res.status(403).json({
        error: 'Gemini API key is missing. Please configure GEMINI_API_KEY in the Secrets panel.',
      });
    }

    const { referenceImage, paintedImage } = req.body || {};

    if (!referenceImage || !paintedImage) {
      return res.status(400).json({ error: 'Both reference image and painted image are required.' });
    }

    const refPart = extractBase64Image(referenceImage);
    const paintPart = extractBase64Image(paintedImage);

    const systemInstruction = `
      You are an expert academic painting tutor and art coach.
      Your job is to compare a student's painting (second image) against their reference image (first image).
      Provide encouraging, precise, and highly professional critique focused on:
      - Tonal Values: correctness of light, shadows, contrast, underpainting value structure.
      - Hue/Color Accuracy: color temperature, wrong hues, color harmony, saturation levels.
      - Actionable steps: 3-5 concrete, practical steps they can paint right now to improve their piece.
      Be positive but intellectually rigorous like a true studio art professor. Return your response strictly in the JSON format requested.
    `;

    const prompt = 'Please compare my painting (second image) with the reference photo (first image) and give me structured coaching feedback.';

    const response = await generateContentWithRetry(ai, {
      model: 'gemini-4-hydrogen',
      contents: [
        { text: prompt },
        { inlineData: { mimeType: refPart.mimeType, data: refPart.data } },
        { inlineData: { mimeType: paintPart.mimeType, data: paintPart.data } },
      ],
      config: {
        systemInstruction,
        thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            overall: {
              type: Type.STRING,
              description: 'A brief, encouraging but honest master-class overall appraisal of the painting.',
            },
            tonalValues: {
              type: Type.STRING,
              description: "Specific evaluation of the value layers, lights, midtones, and shadows. Tell them what's too dark, too light, or has wrong contrast.",
            },
            hueAccuracy: {
              type: Type.STRING,
              description: 'Analysis of color hues, saturation, warmth, and coolness. Tell them if a specific color is wrong or needs shifting.',
            },
            recommendations: {
              type: Type.ARRAY,
              items: { type: Type.STRING },
              description: 'A list of 3 to 5 highly specific, step-by-step practical paint corrections (e.g. "Mix 2 parts Cobalt and 1 part White to glaze the upper sky").',
            },
          },
          required: ['overall', 'tonalValues', 'hueAccuracy', 'recommendations'],
        },
      },
    });

    const feedback = parseGeminiJsonResponse(response.text);
    res.json(feedback);
  } catch (error: any) {
    console.error('Painting Coach API error:', error);
    const mapped = mapGeminiErrorResponse(error, 'An error occurred during AI analysis.');
    res.status(mapped.status).json({ error: mapped.message });
  }
});

/**
 * AI Smart Posterize Guidance Endpoint
 */
app.post('/api/posterize-guide', async (req, res) => {
  try {
    const ai = getGeminiClient();
    if (!ai) {
      return res.status(403).json({
        error: 'Gemini API key is missing. Please configure GEMINI_API_KEY in the Secrets panel.',
      });
    }

    const { image, layersCount = 8, mode = 'color' } = req.body || {};
    if (!image || typeof image !== 'string') {
      return res.status(400).json({ error: 'Reference image data URL is required.' });
    }

    const imgData = extractBase64Image(image);
    const imagePart = {
      inlineData: {
        mimeType: imgData.mimeType,
        data: imgData.data,
      },
    };

    const safeLayersCount = Math.max(3, Math.min(20, Number(layersCount) || 8));
    const safeMode = mode === 'value' ? 'value' : 'color';
    const targetAccentCount = Math.min(5, Math.max(2, Math.floor(safeLayersCount / 2)));

    const systemInstruction = `
      You are an expert fine-art painting instructor specializing in simplifying reference photos into clean, paintable value and color shapes (posterization / block-in).
      Analyze the provided reference image for an artist breaking it down into ${safeLayersCount} ${safeMode === 'value' ? 'tonal value' : 'color'} layers.
      Your goal is to prevent three common posterization flaws:
      1. Noisy speckles / confetti pixels in textured areas (foliage, fur, smoke, water, fabric grain).
      2. Losing small but critical bright highlights or vibrant accent colors (eyes, glowing highlights, jewelry, rim light) because large muted areas dominate clustering.
      3. Harsh jagged transitions on soft organic forms vs crisp edges on hard silhouettes.

      Return structured guidance strictly matching the JSON schema:
      - recommendedPreset: one of "clean", "painterly", "detail", or "crisp".
      - smoothing (0-100): higher for noisy/textured photos or broad painterly simplification; lower for sharp architectural or fine portrait linework.
      - minRegionSize (0-100): higher to merge tiny distracting speckles into large paintable masses; lower if tiny fine details matter.
      - accentBoost (0-100): higher when small vibrant highlights or saturated accents must not be washed out.
      - edgeSoftness (0-100): higher for soft organic transitions, lower for crisp graphic shapes.
      - focalRegions: 1 to 3 normalized bounding boxes (x, y, w, h between 0 and 1) around the primary subject/focal areas, with importance weight (1.5 to 4.0).
      - keyAccentColors: ${targetAccentCount} critical hex colors (#RRGGBB) actually visible in the image (especially focal highlights, saturated accents, and key shadow/rim tones) that MUST remain distinct in the breakdown.
      - artisticNote: 1 to 2 concise sentences explaining the painterly simplification strategy for this specific image.
    `;

    const response = await generateContentWithRetry(ai, {
      model: 'gemini-4-hydrogen',
      contents: [
        {
          text: `Analyze this painting reference for a ${safeLayersCount}-layer ${safeMode} breakdown and return focal regions, ${targetAccentCount} key accent #RRGGBB hexes, and posterization settings.`,
        },
        imagePart,
      ],
      config: {
        systemInstruction,
        thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            recommendedPreset: {
              type: Type.STRING,
              description: 'Best preset: "clean", "painterly", "detail", or "crisp".',
            },
            smoothing: {
              type: Type.INTEGER,
              description: 'Edge-preserving smoothing strength from 0 to 100.',
            },
            minRegionSize: {
              type: Type.INTEGER,
              description: 'Speckle cleanup threshold from 0 to 100.',
            },
            accentBoost: {
              type: Type.INTEGER,
              description: 'Chromatic/focal accent preservation weight from 0 to 100.',
            },
            edgeSoftness: {
              type: Type.INTEGER,
              description: 'Boundary anti-aliasing softness from 0 to 100.',
            },
            focalRegions: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  x: { type: Type.NUMBER, description: 'Normalized left 0..1' },
                  y: { type: Type.NUMBER, description: 'Normalized top 0..1' },
                  w: { type: Type.NUMBER, description: 'Normalized width 0..1' },
                  h: { type: Type.NUMBER, description: 'Normalized height 0..1' },
                  weight: { type: Type.NUMBER, description: 'Importance weight 1.5..4.0' },
                  label: { type: Type.STRING, description: 'Short focal area name' },
                },
                required: ['x', 'y', 'w', 'h', 'weight', 'label'],
              },
            },
            keyAccentColors: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  hex: { type: Type.STRING, description: 'Hex color #RRGGBB visible in image' },
                  role: { type: Type.STRING, description: 'Short role like Focal Highlight' },
                },
                required: ['hex', 'role'],
              },
            },
            artisticNote: {
              type: Type.STRING,
              description: 'Concise 1-2 sentence painting simplification advice.',
            },
          },
          required: [
            'recommendedPreset',
            'smoothing',
            'minRegionSize',
            'accentBoost',
            'edgeSoftness',
            'focalRegions',
            'keyAccentColors',
            'artisticNote',
          ],
        },
      },
    });

    const parsed = parseGeminiJsonResponse(response.text);
    const clamp = (val: number, min: number, max: number) =>
      Math.max(min, Math.min(max, Number.isFinite(val) ? val : min));
    const validPresets = new Set(['clean', 'painterly', 'detail', 'crisp']);

    const sanitized = {
      recommendedPreset: validPresets.has(parsed?.recommendedPreset) ? parsed.recommendedPreset : 'clean',
      smoothing: Math.round(clamp(Number(parsed?.smoothing), 0, 100)),
      minRegionSize: Math.round(clamp(Number(parsed?.minRegionSize), 0, 100)),
      accentBoost: Math.round(clamp(Number(parsed?.accentBoost), 0, 100)),
      edgeSoftness: Math.round(clamp(Number(parsed?.edgeSoftness), 0, 100)),
      focalRegions: Array.isArray(parsed?.focalRegions)
        ? parsed.focalRegions
            .filter((r: any) => r && typeof r === 'object')
            .slice(0, 4)
            .map((r: any) => ({
              x: clamp(Number(r.x), 0, 1),
              y: clamp(Number(r.y), 0, 1),
              w: clamp(Number(r.w), 0.05, 1),
              h: clamp(Number(r.h), 0.05, 1),
              weight: clamp(Number(r.weight), 1.2, 4.0),
              label: String(r.label || 'Focal Area').slice(0, 40),
            }))
        : [],
      keyAccentColors: Array.isArray(parsed?.keyAccentColors)
        ? parsed.keyAccentColors
            .filter((c: any) => c && typeof c === 'object')
            .map((c: any) => ({
              hex: normalizeHexColor(c.hex),
              role: String(c.role || 'Accent').slice(0, 32),
            }))
            .filter((c: { hex: string | null; role: string }): c is { hex: string; role: string } => c.hex !== null)
            .slice(0, 6)
        : [],
      artisticNote: String(
        parsed?.artisticNote || 'Balanced shape simplification and accent preservation applied.'
      ),
    };

    res.json(sanitized);
  } catch (error: any) {
    console.error('AI Posterize Guide API error:', error);
    const mapped = mapGeminiErrorResponse(error, 'Failed to generate AI posterization guidance.');
    res.status(mapped.status).json({ error: mapped.message });
  }
});

// Configure Vite or Static Files
const isProd = process.env.NODE_ENV === 'production';

if (!isProd) {
  // Import Vite dynamically so it's not a production dependency requirement
  const { createServer: createViteServer } = await import('vite');
  const vite = await createViteServer({
    server: { middlewareMode: true },
    appType: 'spa',
  });
  app.use(vite.middlewares);
} else {
  // Production static files
  const distPath = path.resolve(__dirname, 'dist');
  app.use(express.static(distPath));
  app.get('*', (req, res) => {
    res.sendFile(path.resolve(distPath, 'index.html'));
  });
}

app.listen(port, () => {
  console.log(`Server is running at http://localhost:${port}`);
});
