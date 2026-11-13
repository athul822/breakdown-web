/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useRef, useState } from 'react';
import { Upload as UploadIcon } from 'lucide-react';

interface UploadProps {
  onImageSelected: (dataUrl: string) => void;
  label?: string;
  subLabel?: string;
  id?: string;
}

export default function Upload({
  onImageSelected,
  label = "Upload Reference Image",
  subLabel = "Drag and drop or click to choose a photo",
  id = "image-uploader"
}: UploadProps) {
  const [isDragOver, setIsDragOver] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const processFile = (file: File) => {
    if (!file.type.startsWith('image/')) {
      alert('Please upload a valid image file (PNG, JPG).');
      return;
    }

    const reader = new FileReader();
    reader.onload = (e) => {
      if (e.target?.result && typeof e.target.result === 'string') {
        onImageSelected(e.target.result);
      }
    };
    reader.onerror = (err) => {
      console.error('Failed to read image file', err);
    };
    reader.readAsDataURL(file);
  };

  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragOver(true);
  };

  const handleDragLeave = () => {
    setIsDragOver(false);
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragOver(false);
    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      processFile(e.dataTransfer.files[0]);
    }
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files && e.target.files.length > 0) {
      processFile(e.target.files[0]);
    }
  };

  const triggerFileInput = () => {
    fileInputRef.current?.click();
  };

  return (
    <div
      id={id}
      className={`relative border-2 border-dashed rounded-xl p-8 text-center cursor-pointer transition-all duration-300 ${
        isDragOver
          ? 'border-amber-500 bg-amber-50/10'
          : 'border-slate-700 bg-slate-900/40 hover:border-slate-500 hover:bg-slate-900/60'
      }`}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
      onClick={triggerFileInput}
      style={{ minHeight: '180px' }}
    >
      <input
        type="file"
        ref={fileInputRef}
        onChange={handleFileChange}
        accept="image/*"
        className="hidden"
      />
      <div className="flex flex-col items-center justify-center space-y-4">
        <div className="p-4 bg-slate-800/80 rounded-full text-amber-400 group-hover:scale-105 transition-transform">
          <UploadIcon className="w-8 h-8" />
        </div>
        <div className="space-y-1">
          <p className="text-base font-semibold text-slate-200">{label}</p>
          <p className="text-xs text-slate-400">{subLabel}</p>
        </div>
        <button
          type="button"
          className="px-4 py-2 text-xs font-semibold bg-amber-500 hover:bg-amber-400 text-slate-950 rounded-lg shadow-sm transition-all duration-200"
          style={{ minHeight: '44px', minWidth: '120px' }}
          onClick={(e) => {
            e.stopPropagation();
            triggerFileInput();
          }}
        >
          Select File
        </button>
      </div>
    </div>
  );
}
