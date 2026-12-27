import React, { useState, useEffect } from 'react';
import {
  FolderOpen,
  Save,
  Plus,
  Trash2,
  Edit2,
  X,
  Search,
  Calendar,
  Sparkles,
  Sliders,
  Image as ImageIcon,
  Check,
  Clock,
  AlertCircle,
  Scan
} from 'lucide-react';
import { BreakdownProject } from '../types/project';
import { StudioMode } from './Toolbar';

interface ProjectManagerProps {
  user: any; // User | null
  projects: BreakdownProject[];
  onSaveProject: (project: BreakdownProject) => Promise<void>;
  onDeleteProject: (projectId: string) => Promise<void>;
  onLoadProject: (project: BreakdownProject) => void;
  onOpenAdvancedAr?: (project: BreakdownProject) => void;
  onClose: () => void;
  // Current studio state to allow saving
  currentStudioState: {
    originalImage: string | null;
    mode: StudioMode;
    layersCount: number;
    showOutline: boolean;
    outlineOpacity: number;
    outlineThreshold: number;
    selectedPaletteId: string;
  };
  activeProject: BreakdownProject | null;
}

export default function ProjectManager({
  user,
  projects,
  onSaveProject,
  onDeleteProject,
  onLoadProject,
  onOpenAdvancedAr,
  onClose,
  currentStudioState,
  activeProject,
}: ProjectManagerProps) {
  const [searchQuery, setSearchQuery] = useState('');
  const [newProjectName, setNewProjectName] = useState('');
  const [saveAsNewCopy, setSaveAsNewCopy] = useState(false);
  const [editingProjectId, setEditingProjectId] = useState<string | null>(null);
  const [editingName, setEditingName] = useState('');
  const [deleteConfirmId, setDeleteConfirmId] = useState<string | null>(null);
  const [toast, setToast] = useState<{ message: string; type: 'success' | 'error' | 'info' } | null>(null);
  const [isSaving, setIsSaving] = useState(false);

  // Auto-generate default project name when studio state changes or active project changes
  useEffect(() => {
    if (activeProject) {
      setNewProjectName(activeProject.name);
      setSaveAsNewCopy(false);
    } else if (currentStudioState.originalImage) {
      const dateStr = new Date().toLocaleDateString(undefined, {
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      });
      setNewProjectName(`Breakdown Project - ${dateStr}`);
    } else {
      setNewProjectName('');
    }
  }, [currentStudioState.originalImage, activeProject]);

  const showToast = (message: string, type: 'success' | 'error' | 'info' = 'success') => {
    setToast({ message, type });
  };

  useEffect(() => {
    if (toast) {
      const timer = setTimeout(() => setToast(null), 4000);
      return () => clearTimeout(timer);
    }
  }, [toast]);

  // Handle saving the current breakdown
  const handleSaveCurrent = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!currentStudioState.originalImage) {
      showToast('No active breakdown image to save! Open an image in the studio first.', 'error');
      return;
    }
    if (!newProjectName.trim()) {
      showToast('Please enter a project name.', 'error');
      return;
    }

    setIsSaving(true);
    try {
      const now = new Date().toISOString();
      const isUpdating = activeProject && !saveAsNewCopy;
      const updatedProj: BreakdownProject = {
        id: isUpdating ? activeProject.id : `project-${Date.now()}`,
        name: newProjectName.trim(),
        createdAt: isUpdating ? activeProject.createdAt : now,
        updatedAt: now,
        originalImage: currentStudioState.originalImage,
        mode: currentStudioState.mode,
        layersCount: currentStudioState.layersCount,
        showOutline: currentStudioState.showOutline,
        outlineOpacity: currentStudioState.outlineOpacity,
        outlineThreshold: currentStudioState.outlineThreshold,
        selectedPaletteId: currentStudioState.selectedPaletteId,
        ...(isUpdating && activeProject.arCalibration
          ? { arCalibration: activeProject.arCalibration }
          : {}),
        ...(isUpdating && activeProject.arRegistration
          ? { arRegistration: activeProject.arRegistration }
          : {}),
      };

      await onSaveProject(updatedProj);
      showToast(
        isUpdating
          ? `Project "${updatedProj.name}" successfully updated!`
          : `Project "${updatedProj.name}" successfully saved!`,
        'success'
      );
      if (!isUpdating) {
        setSaveAsNewCopy(false);
      }
    } catch (err) {
      console.error(err);
      showToast('Failed to save the project. Please try again.', 'error');
    } finally {
      setIsSaving(false);
    }
  };

  // Handle renaming an existing project
  const handleRename = async (proj: BreakdownProject) => {
    if (!editingName.trim()) {
      showToast('Name cannot be empty.', 'error');
      return;
    }

    try {
      const updatedProj: BreakdownProject = {
        ...proj,
        name: editingName.trim(),
        updatedAt: new Date().toISOString(),
      };
      await onSaveProject(updatedProj);
      showToast(`Renamed project to "${editingName.trim()}"`, 'success');
      setEditingProjectId(null);
    } catch (err) {
      console.error(err);
      showToast('Failed to rename project.', 'error');
    }
  };

  // Handle deleting a project
  const handleDelete = async (id: string, name: string) => {
    try {
      await onDeleteProject(id);
      showToast(`Project "${name}" successfully deleted!`, 'info');
      setDeleteConfirmId(null);
    } catch (err) {
      console.error(err);
      showToast('Failed to delete project.', 'error');
    }
  };

  const filteredProjects = projects.filter((p) =>
    p.name.toLowerCase().includes(searchQuery.toLowerCase())
  );

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-slate-950/80 backdrop-blur-md p-4 animate-fadeIn">
      {/* Toast Notification */}
      {toast && (
        <div
          className={`fixed top-6 right-6 z-[70] flex items-center gap-2.5 px-4 py-3 rounded-xl border shadow-2xl transition duration-300 transform translate-y-0 text-xs font-bold ${
            toast.type === 'success'
              ? 'bg-emerald-950/90 text-emerald-300 border-emerald-800/40'
              : toast.type === 'error'
              ? 'bg-red-950/90 text-red-300 border-red-800/40'
              : 'bg-slate-900/95 text-amber-400 border-slate-800'
          }`}
        >
          <Sparkles className="w-4 h-4 shrink-0" />
          <span>{toast.message}</span>
        </div>
      )}

      <div className="bg-slate-900 border border-slate-800 w-full max-w-4xl h-[90vh] md:h-[80vh] rounded-3xl shadow-2xl flex flex-col overflow-hidden relative">
        {/* Header */}
        <div className="px-6 py-5 border-b border-slate-800 bg-slate-900 flex items-center justify-between shrink-0">
          <div className="flex items-center gap-3">
            <div className="p-2.5 bg-amber-500/10 text-amber-500 border border-amber-500/20 rounded-xl">
              <FolderOpen className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-base font-black text-slate-100 flex items-center gap-2">
                Project Gallery
                {user ? (
                  <span className="text-[10px] bg-emerald-500/10 text-emerald-400 border border-emerald-500/20 px-2 py-0.5 rounded-full font-black uppercase tracking-wider">
                    Cloud Synced
                  </span>
                ) : (
                  <span className="text-[10px] bg-amber-500/10 text-amber-400 border border-amber-500/20 px-2 py-0.5 rounded-full font-black uppercase tracking-wider">
                    Local Device
                  </span>
                )}
              </h2>
              <p className="text-xs text-slate-400">Save and load your paint breakdown configurations</p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="p-2 text-slate-400 hover:text-slate-100 hover:bg-slate-800 rounded-xl transition cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Content Area */}
        <div className="flex-1 flex flex-col md:flex-row overflow-hidden">
          {/* Left panel: Save current breakdown form */}
          <div className="w-full md:w-80 border-r border-slate-800 p-6 bg-slate-950/40 shrink-0 flex flex-col justify-between overflow-y-auto">
            <div className="space-y-5">
              <div className="space-y-1">
                <h3 className="text-xs font-black text-slate-300 uppercase tracking-widest">Save Current Studio</h3>
                <p className="text-xs text-slate-400">Save your active image breakdown parameters so you can return to them later.</p>
              </div>

              {currentStudioState.originalImage ? (
                <form onSubmit={handleSaveCurrent} className="space-y-4">
                  {/* Miniature Preview Card */}
                  <div className="relative aspect-video rounded-xl overflow-hidden border border-slate-800 bg-slate-900 group">
                    <img
                      src={currentStudioState.originalImage}
                      alt="Current breakdown"
                      className="w-full h-full object-cover opacity-80"
                      referrerPolicy="no-referrer"
                    />
                    <div className="absolute inset-0 bg-gradient-to-t from-slate-950 via-transparent to-transparent flex items-end p-3">
                      <div className="text-[10px] font-bold text-slate-300 flex items-center gap-1.5 uppercase tracking-wider bg-slate-900/90 backdrop-blur px-2 py-0.5 rounded-full border border-slate-800">
                        <Sliders className="w-3 h-3 text-amber-500" />
                        {currentStudioState.mode === 'color' ? 'Color Mode' : 'Value Mode'} • {currentStudioState.layersCount} Layers
                      </div>
                    </div>
                  </div>

                  <div className="space-y-2">
                    <label className="text-[10px] font-black text-slate-400 uppercase tracking-wider block">Project Name</label>
                    <input
                      type="text"
                      value={newProjectName}
                      onChange={(e) => setNewProjectName(e.target.value)}
                      placeholder="e.g. Sunset Portrait Breakdown"
                      className="w-full px-3 py-2 bg-slate-900 border border-slate-800 rounded-xl text-xs text-slate-100 placeholder-slate-500 focus:outline-none focus:border-amber-500/50"
                      required
                    />
                  </div>

                  {activeProject && (
                    <div className="flex items-center gap-2 py-1 select-none">
                      <input
                        type="checkbox"
                        id="saveAsNewCopy"
                        checked={saveAsNewCopy}
                        onChange={(e) => setSaveAsNewCopy(e.target.checked)}
                        className="w-4 h-4 rounded border-slate-850 bg-slate-900 text-amber-500 focus:ring-amber-500/50 cursor-pointer"
                      />
                      <label htmlFor="saveAsNewCopy" className="text-xs text-slate-400 font-medium cursor-pointer">
                        Save as a new copy
                      </label>
                    </div>
                  )}

                  <button
                    type="submit"
                    disabled={isSaving}
                    className="w-full flex items-center justify-center gap-2 py-2.5 bg-amber-500 hover:bg-amber-400 text-slate-950 font-black rounded-xl text-xs transition duration-200 cursor-pointer disabled:opacity-50"
                  >
                    <Save className="w-4 h-4" />
                    {isSaving
                      ? 'Saving Project...'
                      : activeProject && !saveAsNewCopy
                      ? 'Update Current Project'
                      : 'Save State'}
                  </button>
                </form>
              ) : (
                <div className="p-4 bg-slate-900/50 border border-slate-800/60 rounded-xl text-center space-y-3">
                  <ImageIcon className="w-8 h-8 text-slate-600 mx-auto animate-pulse" />
                  <p className="text-xs text-slate-500 leading-relaxed">
                    Upload or select a reference photo in the main studio to enable saving projects.
                  </p>
                </div>
              )}
            </div>

            <div className="pt-6 border-t border-slate-800/40 text-[10px] text-slate-500 leading-relaxed space-y-1">
              <p className="font-bold flex items-center gap-1.5 text-slate-400">
                <Clock className="w-3.5 h-3.5 text-amber-500/70" />
                No Large Files Uploaded
              </p>
              <p>We preserve settings & image sources natively to keep loading ultra-fast without wasting system storage.</p>
            </div>
          </div>

          {/* Right panel: Project list */}
          <div className="flex-1 flex flex-col overflow-hidden bg-slate-900/40">
            {/* Search/Filter Bar */}
            <div className="p-4 border-b border-slate-800/80 bg-slate-900/30 flex items-center gap-3 shrink-0">
              <div className="relative flex-1">
                <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-500" />
                <input
                  type="text"
                  placeholder="Search project name..."
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  className="w-full pl-10 pr-4 py-2 bg-slate-950/80 border border-slate-800 rounded-xl text-xs text-slate-100 placeholder-slate-500 focus:outline-none focus:border-amber-500/50"
                />
              </div>
            </div>

            {/* Project Cards Grid */}
            <div className="flex-1 overflow-y-auto p-6">
              {filteredProjects.length > 0 ? (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  {filteredProjects.map((proj) => {
                    const isEditing = editingProjectId === proj.id;
                    const isDeleting = deleteConfirmId === proj.id;

                    return (
                      <div
                        key={proj.id}
                        className="bg-slate-900/90 border border-slate-800 hover:border-slate-700/80 rounded-2xl p-4 flex flex-col justify-between gap-4 transition duration-200 group relative shadow-md"
                      >
                        {/* Card body */}
                        <div className="flex gap-4">
                          {/* Image preview thumbnail */}
                          <div className="w-16 h-16 rounded-lg overflow-hidden border border-slate-800/80 bg-slate-950 shrink-0 relative bg-cover bg-center" style={{ backgroundImage: `url(${proj.originalImage})` }}>
                            <div className="absolute inset-0 bg-black/15" />
                          </div>

                          {/* Info block */}
                          <div className="flex-1 min-w-0 space-y-1">
                            {isEditing ? (
                              <div className="flex items-center gap-1.5">
                                <input
                                  type="text"
                                  value={editingName}
                                  onChange={(e) => setEditingName(e.target.value)}
                                  className="flex-1 px-2 py-1 bg-slate-950 border border-slate-800 rounded-lg text-xs text-slate-100 focus:outline-none"
                                  autoFocus
                                />
                                <button
                                  onClick={() => handleRename(proj)}
                                  className="p-1 bg-amber-500 hover:bg-amber-400 text-slate-950 rounded-lg cursor-pointer"
                                  title="Save Name"
                                >
                                  <Check className="w-3.5 h-3.5" />
                                </button>
                                <button
                                  onClick={() => setEditingProjectId(null)}
                                  className="p-1 bg-slate-800 hover:bg-slate-700 text-slate-300 rounded-lg cursor-pointer"
                                  title="Cancel"
                                >
                                  <X className="w-3.5 h-3.5" />
                                </button>
                              </div>
                            ) : (
                              <h4 className="text-xs font-black text-slate-100 line-clamp-1 group-hover:text-amber-400 transition">
                                {proj.name}
                              </h4>
                            )}

                            <div className="text-[10px] text-slate-400 font-medium space-y-0.5">
                              <p className="flex items-center gap-1">
                                <Calendar className="w-3 h-3 text-slate-500" />
                                {new Date(proj.updatedAt).toLocaleDateString(undefined, {
                                  month: 'short',
                                  day: 'numeric',
                                  year: 'numeric'
                                })}
                              </p>
                              <p className="text-amber-500/90 font-semibold tracking-wide uppercase text-[9px] bg-slate-950/40 px-2 py-0.5 rounded-md border border-slate-800 inline-block">
                                {proj.mode === 'color' ? 'Color' : 'Value Value'} • {proj.layersCount} layers
                              </p>
                            </div>
                          </div>
                        </div>

                        {/* Actions block */}
                        <div className="flex items-center justify-between border-t border-slate-800/50 pt-3">
                          {isDeleting ? (
                            <div className="flex items-center justify-between w-full bg-red-950/25 border border-red-900/30 p-2 rounded-xl text-[10px]">
                              <span className="text-red-400 font-bold flex items-center gap-1">
                                <AlertCircle className="w-3.5 h-3.5" />
                                Delete permanently?
                              </span>
                              <div className="flex gap-1.5">
                                <button
                                  onClick={() => handleDelete(proj.id, proj.name)}
                                  className="px-2.5 py-1 bg-red-600 hover:bg-red-500 text-white font-black rounded-lg cursor-pointer"
                                >
                                  Yes
                                </button>
                                <button
                                  onClick={() => setDeleteConfirmId(null)}
                                  className="px-2.5 py-1 bg-slate-800 hover:bg-slate-700 text-slate-300 font-black rounded-lg cursor-pointer"
                                >
                                  No
                                </button>
                              </div>
                            </div>
                          ) : (
                            <>
                              <div className="flex items-center gap-1.5 flex-wrap">
                                <button
                                  onClick={() => {
                                    onLoadProject(proj);
                                    showToast(`Loaded project "${proj.name}"!`, 'success');
                                  }}
                                  className="flex items-center gap-1.5 px-3 py-1.5 bg-slate-950 hover:bg-slate-850 text-amber-400 hover:text-amber-300 font-black rounded-xl text-[10px] transition border border-slate-800 cursor-pointer whitespace-nowrap"
                                >
                                  <FolderOpen className="w-3.5 h-3.5" />
                                  Open Breakdown
                                </button>
                                {onOpenAdvancedAr && (
                                  <button
                                    onClick={() => onOpenAdvancedAr(proj)}
                                    className="flex items-center gap-1 px-2.5 py-1.5 bg-slate-950 hover:bg-slate-800 text-slate-200 hover:text-amber-300 font-bold rounded-xl text-[10px] transition border border-slate-800 cursor-pointer whitespace-nowrap"
                                    title={
                                      proj.arCalibration
                                        ? `Calibrated with AR board ${proj.arCalibration.boardId}`
                                        : proj.arRegistration
                                        ? `Legacy AR board ${proj.arRegistration.boardId}`
                                        : 'Set up Advanced AR registration board'
                                    }
                                  >
                                    <Scan className="w-3 h-3 text-amber-500" />
                                    <span>
                                      {proj.arCalibration || proj.arRegistration ? 'AR Board' : 'AR Setup'}
                                    </span>
                                  </button>
                                )}
                              </div>

                              <div className="flex items-center gap-1">
                                <button
                                  onClick={() => {
                                    setEditingProjectId(proj.id);
                                    setEditingName(proj.name);
                                  }}
                                  className="p-1.5 bg-slate-950 hover:bg-slate-800 text-slate-400 hover:text-slate-200 border border-slate-800/60 rounded-xl transition cursor-pointer"
                                  title="Rename Project"
                                >
                                  <Edit2 className="w-3.5 h-3.5" />
                                </button>
                                <button
                                  onClick={() => setDeleteConfirmId(proj.id)}
                                  className="p-1.5 bg-slate-950 hover:bg-red-950/30 text-slate-400 hover:text-red-400 border border-slate-800/60 rounded-xl transition cursor-pointer"
                                  title="Delete Project"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              </div>
                            </>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <div className="h-full flex flex-col items-center justify-center text-center p-8 border border-dashed border-slate-800 rounded-3xl space-y-4">
                  <div className="p-4 bg-slate-900 border border-slate-800 text-slate-500 rounded-2xl">
                    <FolderOpen className="w-8 h-8" />
                  </div>
                  <div className="space-y-1">
                    <h3 className="text-sm font-bold text-slate-300">No Projects Found</h3>
                    <p className="text-xs text-slate-500 max-w-xs leading-relaxed">
                      {searchQuery
                        ? "No saved breakdowns match your search query."
                        : "You haven't saved any image breakdowns yet. Fill out the form on the left to create one!"}
                    </p>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
