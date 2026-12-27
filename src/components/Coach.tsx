/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState } from 'react';
import { Sparkles, RefreshCw, Upload as UploadIcon, CheckCircle, Award, Compass, MessageCircle, Layers } from 'lucide-react';
import Upload from './Upload';
import { compressBase64Image, loadImage, resizeImageToCanvas } from '../utils/image';

interface CoachFeedback {
  overall: string;
  tonalValues: string;
  hueAccuracy: string;
  recommendations: string[];
}

interface CoachProps {
  referenceImage: string | null;
}

export default function Coach({ referenceImage }: CoachProps) {
  const [studentPainting, setStudentPainting] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<CoachFeedback | null>(null);
  const [isAnalyzing, setIsAnalyzing] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [loadingStep, setLoadingStep] = useState<string>('');

  const loadingSteps = [
    'Scanning color frequency spectra...',
    'Comparing value hierarchies in LAB space...',
    'Analyzing contrast distribution...',
    'Assessing color temperature balances...',
    'Consulting master landscape techniques...',
    'Drafting actionable easel guide steps...',
  ];

  const handleAnalyze = async () => {
    if (!referenceImage || !studentPainting) return;

    setIsAnalyzing(true);
    setFeedback(null);
    setError(null);

    // Dynamic loading steps interval
    let stepIdx = 0;
    setLoadingStep(loadingSteps[0]);
    const stepInterval = setInterval(() => {
      stepIdx = (stepIdx + 1) % loadingSteps.length;
      setLoadingStep(loadingSteps[stepIdx]);
    }, 2800);

    try {
      const prepareImageForAi = async (imgSrc: string): Promise<string> => {
        if (imgSrc.startsWith('data:image/')) {
          return compressBase64Image(imgSrc, 1024);
        }
        const img = await loadImage(imgSrc);
        const canvas = resizeImageToCanvas(img, 1024);
        return canvas.toDataURL('image/jpeg', 0.85);
      };

      const [compactReference, compactPainted] = await Promise.all([
        prepareImageForAi(referenceImage),
        prepareImageForAi(studentPainting),
      ]);

      const res = await fetch('/api/coach', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          referenceImage: compactReference,
          paintedImage: compactPainted,
        }),
      });

      clearInterval(stepInterval);

      const rawText = await res.text();
      let data: any = null;
      try {
        data = rawText ? JSON.parse(rawText) : null;
      } catch {
        data = null;
      }

      if (!res.ok) {
        throw new Error(
          data?.error ||
            (res.status === 413
              ? 'Uploaded images are too large for analysis.'
              : `Server error (HTTP ${res.status}). Please verify GEMINI_API_KEY config.`)
        );
      }

      if (!data || typeof data !== 'object') {
        throw new Error('Unexpected response format from AI Painting Coach.');
      }

      setFeedback(data as CoachFeedback);
    } catch (err: any) {
      clearInterval(stepInterval);
      setError(err?.message || 'An error occurred during critique generation.');
    } finally {
      setIsAnalyzing(false);
    }
  };

  return (
    <div id="painting-coach-container" className="space-y-8 animate-fadeIn">
      {/* Title block */}
      <div className="bg-slate-900 border border-slate-800 rounded-xl p-6 shadow-xl">
        <h2 className="text-xl font-bold text-slate-100 flex items-center gap-2.5">
          <Sparkles className="w-5.5 h-5.5 text-amber-500 animate-pulse" />
          AI Painting Coach (Phase 5)
        </h2>
        <p className="text-xs text-slate-400 mt-2 leading-relaxed">
          How is your canvas looking? Upload a snapshot of your physical painting. Our master art coach will compare it with the original reference image and give you academic-grade advice on values, hue adjustments, and how to mix your paints to fix any errors!
        </p>
      </div>

      {/* Side-by-side comparative uploads */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        {/* Reference Image Thumbnail */}
        <div className="bg-slate-900 border border-slate-800 rounded-xl p-6 shadow-xl flex flex-col justify-between">
          <h3 className="text-xs font-bold text-slate-400 uppercase tracking-wider mb-3">1. Original Reference Image</h3>
          {referenceImage ? (
            <div className="relative aspect-auto max-h-[220px] rounded-lg overflow-hidden border border-slate-800 bg-slate-950 flex items-center justify-center">
              <img src={referenceImage} alt="Reference thumbnail" className="max-h-[220px] w-auto object-contain" />
              <div className="absolute top-2 left-2 bg-slate-950/80 px-2 py-0.5 rounded text-[10px] text-amber-500 font-bold border border-slate-800">
                Active Reference
              </div>
            </div>
          ) : (
            <div className="border border-dashed border-slate-800 rounded-lg p-8 text-center text-slate-500 text-xs">
              Please upload a reference image in the Breakdown Studio tab first.
            </div>
          )}
          <div className="mt-4 text-[10px] text-slate-500 text-center font-medium">
            This will be used as the color and value benchmark.
          </div>
        </div>

        {/* Canvas Snapshot Upload */}
        <div className="bg-slate-900 border border-slate-800 rounded-xl p-6 shadow-xl flex flex-col justify-between">
          <h3 className="text-xs font-bold text-slate-400 uppercase tracking-wider mb-3">2. Your Canvas Painting</h3>
          {studentPainting ? (
            <div className="relative aspect-auto max-h-[220px] rounded-lg overflow-hidden border border-slate-800 bg-slate-950 flex items-center justify-center group">
              <img src={studentPainting} alt="Your painting thumbnail" className="max-h-[220px] w-auto object-contain" />
              <button
                onClick={() => setStudentPainting(null)}
                className="absolute top-2 right-2 bg-red-500/90 text-white rounded px-2.5 py-1 text-[10px] font-bold border border-red-600 shadow-sm hover:bg-red-400 transition"
                style={{ minHeight: '32px' }}
              >
                Clear Painting
              </button>
            </div>
          ) : (
            <Upload
              id="student-uploader"
              onImageSelected={(dataUrl) => setStudentPainting(dataUrl)}
              label="Upload Painting Photo"
              subLabel="Take a photo of your canvas and drop it here"
            />
          )}
          <div className="mt-4 text-[10px] text-slate-500 text-center font-medium">
            Capture with balanced light for maximum color accuracy.
          </div>
        </div>
      </div>

      {/* Control Actions */}
      <div className="flex items-center justify-center">
        <button
          onClick={handleAnalyze}
          disabled={!referenceImage || !studentPainting || isAnalyzing}
          className="flex items-center gap-2 px-8 py-3.5 bg-gradient-to-r from-amber-500 to-amber-600 hover:from-amber-400 hover:to-amber-500 disabled:from-slate-800 disabled:to-slate-800 text-slate-950 disabled:text-slate-500 font-bold rounded-xl shadow-lg shadow-amber-500/10 hover:shadow-amber-500/25 transition-all duration-300 disabled:shadow-none"
          style={{ minHeight: '48px', minWidth: '220px' }}
        >
          {isAnalyzing ? (
            <>
              <RefreshCw className="w-5 h-5 animate-spin" />
              Analyzing Canvas...
            </>
          ) : (
            <>
              <Sparkles className="w-5 h-5" />
              Critique My Painting
            </>
          )}
        </button>
      </div>

      {/* Loading overlay / state */}
      {isAnalyzing && (
        <div className="bg-slate-900 border border-slate-800 rounded-xl p-8 shadow-xl text-center space-y-4 animate-pulse max-w-md mx-auto">
          <RefreshCw className="w-8 h-8 text-amber-500 animate-spin mx-auto" />
          <p className="text-sm font-semibold text-slate-200">{loadingStep}</p>
          <p className="text-xs text-slate-500 italic max-w-xs mx-auto">
            "An artist is not paid for his labor but for his vision." — Whistler
          </p>
        </div>
      )}

      {/* Error state */}
      {error && (
        <div className="bg-red-500/10 border border-red-500/20 rounded-xl p-6 text-center text-red-400 text-xs font-semibold max-w-lg mx-auto">
          <p className="font-bold mb-1">Critique Failed</p>
          <p className="text-red-300">{error}</p>
        </div>
      )}

      {/* Feedback Results */}
      {feedback && !isAnalyzing && (
        <div className="bg-slate-900 border border-slate-800 rounded-xl p-6 md:p-8 shadow-2xl space-y-8 animate-fadeIn">
          <div className="flex items-center gap-3 border-b border-slate-800 pb-4">
            <Award className="w-6 h-6 text-amber-500" />
            <div>
              <h3 className="text-base font-bold text-slate-200">Academic Studio Critique</h3>
              <p className="text-[10px] text-slate-500 font-medium">Generated in real-time by your Art Coach</p>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
            {/* Overall Summary Card */}
            <div className="bg-slate-950 p-5 rounded-xl border border-slate-850 space-y-3">
              <h4 className="text-xs font-bold text-slate-400 uppercase tracking-wider flex items-center gap-2">
                <Compass className="w-4 h-4 text-amber-500" />
                Overall Appraisal
              </h4>
              <p className="text-xs text-slate-300 leading-relaxed font-medium">{feedback.overall}</p>
            </div>

            {/* Tonal Values Critique */}
            <div className="bg-slate-950 p-5 rounded-xl border border-slate-850 space-y-3">
              <h4 className="text-xs font-bold text-slate-400 uppercase tracking-wider flex items-center gap-2">
                <Layers className="w-4 h-4 text-amber-500" />
                Tonal Distribution
              </h4>
              <p className="text-xs text-slate-300 leading-relaxed font-medium">{feedback.tonalValues}</p>
            </div>

            {/* Hue/Color Accuracy Critique */}
            <div className="bg-slate-950 p-5 rounded-xl border border-slate-850 space-y-3">
              <h4 className="text-xs font-bold text-slate-400 uppercase tracking-wider flex items-center gap-2">
                <MessageCircle className="w-4 h-4 text-amber-500" />
                Color temperature & Hue
              </h4>
              <p className="text-xs text-slate-300 leading-relaxed font-medium">{feedback.hueAccuracy}</p>
            </div>
          </div>

          {/* Actionable Easel Recommendations */}
          <div className="border-t border-slate-800/80 pt-6 space-y-4">
            <h4 className="text-xs font-bold text-slate-400 uppercase tracking-wider">Step-by-Step Easel Corrections</h4>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {feedback.recommendations.map((rec, idx) => (
                <div
                  key={idx}
                  className="flex items-start gap-3 bg-slate-950 p-4 rounded-lg border border-slate-800/40 hover:border-slate-800 transition-all"
                >
                  <CheckCircle className="w-4 h-4 text-emerald-500 shrink-0 mt-0.5" />
                  <p className="text-xs text-slate-300 leading-relaxed font-semibold">{rec}</p>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
