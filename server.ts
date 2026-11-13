/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import express from 'express';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { GoogleGenAI, Type } from '@google/genai';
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

// Initialize Gemini SDK with User-Agent telemetry
const apiKey = process.env.GEMINI_API_KEY;
let ai: GoogleGenAI | null = null;

if (apiKey) {
  ai = new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

/**
 * AI Painting Coach Endpoint
 */
app.post('/api/coach', async (req, res) => {
  try {
    if (!ai) {
      return res.status(403).json({
        error: 'Gemini API key is missing. Please configure GEMINI_API_KEY in the Secrets panel.',
      });
    }

    const { referenceImage, paintedImage } = req.body;

    if (!referenceImage || !paintedImage) {
      return res.status(400).json({ error: 'Both reference image and painted image are required.' });
    }

    // Extract base64 parts
    const extractBase64Data = (dataUrl: string) => {
      const match = dataUrl.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/);
      if (!match) {
        throw new Error('Invalid image format. Must be a valid Data URL.');
      }
      return { mimeType: match[1], data: match[2] };
    };

    const refPart = extractBase64Data(referenceImage);
    const paintPart = extractBase64Data(paintedImage);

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

    const response = await ai.models.generateContent({
      model: 'gemini-3.5-flash',
      contents: [
        { text: prompt },
        { inlineData: { mimeType: refPart.mimeType, data: refPart.data } },
        { inlineData: { mimeType: paintPart.mimeType, data: paintPart.data } },
      ],
      config: {
        systemInstruction,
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

    const resultText = response.text;
    if (!resultText) {
      throw new Error('No feedback received from the AI model.');
    }

    const feedback = JSON.parse(resultText);
    res.json(feedback);
  } catch (error: any) {
    console.error('Painting Coach API error:', error);
    res.status(500).json({ error: error.message || 'An error occurred during AI analysis.' });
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
