'use client';

import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';

import { api } from '@/lib/api';
import type { Project, SavedRequest } from '@/types/api';

const STORAGE_KEY = 'aa-project';
const ELIGIBILITY_STORAGE_PREFIX = 'aa-generation-eligibility:';

interface EligibilityStorage {
  selected_ids: string[];
  known_ids: string[];
}

interface ProjectContextValue {
  projects: Project[];
  selectedProjectId: string | null;
  setSelectedProjectId: (id: string | null) => void;
  currentProject: Project | null;
  project: Project | null;
  isLoading: boolean;
  isLoadingProject: boolean;
  error: string | null;
  refreshProjects: () => Promise<void>;
  refreshProject: () => Promise<void>;
  applyGenerationEligibility: (requestIds: string[], enabled: boolean) => void;
}

const ProjectContext = createContext<ProjectContextValue | undefined>(undefined);

/**
 * Load project summaries and the selected project's full detail.
 *
 * Selection is persisted in localStorage so a reload keeps the workspace. The
 * detail request also tells the backend which project is current, which is what
 * the chat and generation routes read.
 *
 * @param props - React children.
 * @returns Provider element.
 */
export function ProjectProvider({ children }: { children: React.ReactNode }) {
  const [projects, setProjects] = useState<Project[]>([]);
  const [selectedProjectId, setSelectedId] = useState<string | null>(null);
  const [project, setProject] = useState<Project | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isLoadingProject, setIsLoadingProject] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const setSelectedProjectId = useCallback((id: string | null) => {
    setSelectedId(id);
    if (id) window.localStorage.setItem(STORAGE_KEY, id);
    else window.localStorage.removeItem(STORAGE_KEY);
  }, []);

  const refreshProjects = useCallback(async () => {
    setIsLoading(true);
    try {
      const data = await api.get<Project[]>('/api/v1/projects');
      setProjects(data);
      setError(null);
      setSelectedId((previous) => {
        const stored = previous ?? window.localStorage.getItem(STORAGE_KEY);
        const keep = stored && data.some((item) => item.id === stored) ? stored : null;
        return keep ?? (data.length ? data[0].id : null);
      });
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not load projects');
    } finally {
      setIsLoading(false);
    }
  }, []);

  const refreshProject = useCallback(async () => {
    const id = selectedProjectId;
    if (!id) {
      setProject(null);
      return;
    }
    setIsLoadingProject(true);
    try {
      const loaded = await api.get<Project>('/api/v1/projects/' + id);
      const endpoints = loaded.endpoints || [];
      const storageKey = ELIGIBILITY_STORAGE_PREFIX + id;
      let stored: EligibilityStorage | null = null;
      try {
        const raw = window.localStorage.getItem(storageKey);
        if (raw) {
          const value: unknown = JSON.parse(raw);
          if (Array.isArray(value)) {
            stored = { selected_ids: value.filter((entry): entry is string => typeof entry === 'string'), known_ids: value.filter((entry): entry is string => typeof entry === 'string') };
          } else if (value && typeof value === 'object') {
            const candidate = value as Partial<EligibilityStorage>;
            if (Array.isArray(candidate.selected_ids) && Array.isArray(candidate.known_ids)) {
              stored = {
                selected_ids: candidate.selected_ids.filter((entry): entry is string => typeof entry === 'string'),
                known_ids: candidate.known_ids.filter((entry): entry is string => typeof entry === 'string'),
              };
            }
          }
        }
      } catch {
        stored = null;
      }
      const selected = new Set(stored?.selected_ids || endpoints
        .filter((item) => item.include_for_generation ?? item.include ?? false)
        .map((item) => item.id));
      const known = new Set(stored?.known_ids || []);
      const liveIds = new Set(endpoints.map((item) => item.id));
      for (const endpoint of endpoints) {
        if (!known.has(endpoint.id)) {
          known.add(endpoint.id);
          if (endpoint.include_for_generation ?? endpoint.include ?? false) selected.add(endpoint.id);
        }
      }
      for (const endpointId of selected) if (!liveIds.has(endpointId)) selected.delete(endpointId);
      for (const endpointId of known) if (!liveIds.has(endpointId)) known.delete(endpointId);
      const eligibility: EligibilityStorage = { selected_ids: [...selected], known_ids: [...known] };
      window.localStorage.setItem(storageKey, JSON.stringify(eligibility));
      const withLocalEligibility = (item: SavedRequest): SavedRequest => ({
        ...item,
        include_for_generation: selected.has(item.id),
        include: selected.has(item.id),
      });
      loaded.endpoints = endpoints.map(withLocalEligibility);
      loaded.collections = (loaded.collections || []).map((collection) => ({
        ...collection,
        requests: (collection.requests || []).map(withLocalEligibility),
      }));
      setProject(loaded);
      setError(null);
    } catch (reason) {
      setProject(null);
      setError(reason instanceof Error ? reason.message : 'Could not load project');
    } finally {
      setIsLoadingProject(false);
    }
  }, [selectedProjectId]);

  /** Persist browser-local eligibility and update the cached project immediately. */
  const applyGenerationEligibility = useCallback((requestIds: string[], enabled: boolean) => {
    const selectedIds = new Set(requestIds);
    if (!project) return;
    const storageKey = ELIGIBILITY_STORAGE_PREFIX + project.id;
    let stored: EligibilityStorage = {
      selected_ids: (project.endpoints || [])
        .filter((request) => request.include_for_generation ?? request.include ?? false)
        .map((request) => request.id),
      known_ids: (project.endpoints || []).map((request) => request.id),
    };
    try {
      const parsed: unknown = JSON.parse(window.localStorage.getItem(storageKey) || 'null');
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const candidate = parsed as Partial<EligibilityStorage>;
        if (Array.isArray(candidate.selected_ids) && Array.isArray(candidate.known_ids)) {
          stored = {
            selected_ids: candidate.selected_ids.filter((entry): entry is string => typeof entry === 'string'),
            known_ids: candidate.known_ids.filter((entry): entry is string => typeof entry === 'string'),
          };
        }
      }
    } catch {
      // Rebuild from the current project snapshot if browser storage is malformed.
    }
    const selected = new Set(stored.selected_ids);
    for (const requestId of selectedIds) {
      if (enabled) selected.add(requestId);
      else selected.delete(requestId);
    }
    const allIds = (project.endpoints || []).map((request) => request.id);
    stored = { selected_ids: [...selected], known_ids: [...new Set([...stored.known_ids, ...allIds])] };
    window.localStorage.setItem(storageKey, JSON.stringify(stored));
    const updateRequest = (request: SavedRequest): SavedRequest => (
      selectedIds.has(String(request.id))
        ? { ...request, include_for_generation: enabled, include: enabled }
        : request
    );
    setProject((current) => {
      if (!current) return current;
      const currentOrder = current.generation_order_ids || [];
      const generationOrder = enabled
        ? [...currentOrder, ...requestIds.filter((id) => !currentOrder.includes(id))]
        : currentOrder.filter((id) => !selectedIds.has(id));
      return {
        ...current,
        endpoints: current.endpoints?.map(updateRequest),
        collections: current.collections?.map((collection) => ({
          ...collection,
          requests: (collection.requests || []).map(updateRequest),
        })),
        generation_order_ids: generationOrder,
      };
    });
  }, [project]);

  useEffect(() => {
    void refreshProjects();
  }, [refreshProjects]);

  // The provider remains mounted while LoginPage transitions into the workspace.
  // Reload project data after sign-in if its initial unauthenticated fetch failed.
  useEffect(() => {
    const onAuthenticated = () => { void refreshProjects(); };
    window.addEventListener('aa-authenticated', onAuthenticated);
    return () => window.removeEventListener('aa-authenticated', onAuthenticated);
  }, [refreshProjects]);

  useEffect(() => {
    if (selectedProjectId) window.localStorage.setItem(STORAGE_KEY, selectedProjectId);
    void refreshProject();
  }, [selectedProjectId, refreshProject]);

  const value = useMemo<ProjectContextValue>(() => ({
    projects,
    selectedProjectId,
    setSelectedProjectId,
    currentProject: project,
    project,
    isLoading,
    isLoadingProject,
    error,
    refreshProjects,
    refreshProject,
    applyGenerationEligibility,
  }), [projects, selectedProjectId, setSelectedProjectId, project, isLoading, isLoadingProject, error, refreshProjects, refreshProject, applyGenerationEligibility]);

  return <ProjectContext.Provider value={value}>{children}</ProjectContext.Provider>;
}

/**
 * Read the active project and reload helpers.
 *
 * @returns Project context value.
 * @throws Error When called outside ProjectProvider.
 */
export function useProject(): ProjectContextValue {
  const context = useContext(ProjectContext);
  if (!context) throw new Error('useProject must be used within a ProjectProvider');
  return context;
}

