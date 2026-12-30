/**
 * Find saved requests by the references scripts use.
 *
 * ai.runRequest and ai.execution.setNextRequest accept a request id, a name,
 * or a path such as "Auth API/Tokens/Login" (collection, folder, request).
 * "Auth API/Login" (collection and request, folders left out) also works. Names are matched exactly first, then without
 * regard to case; an ambiguous match is an error that lists the candidates.
 */
import type { Project, SavedRequest } from '@/types/api';

/** A saved request, its "Collection/Folder/Name" path and its "Collection/Name" short path. */
interface Entry {
  request: SavedRequest;
  path: string;
  short: string;
}

/**
 * Return a request's path: collection name, folder name when it has one, and
 * request name, joined with "/".
 */
export function requestPath(project: Project | null | undefined, request: SavedRequest): string {
  const collection = (project?.collections || []).find((item) => item.id === request.collection_id);
  const folder = request.folder_id ? (collection?.folders || []).find((item) => item.id === request.folder_id) : undefined;
  return [collection?.name, folder?.name, request.name || 'Untitled request'].filter(Boolean).join('/');
}

/** Return the edit distance between two short strings. */
function distance(left: string, right: string): number {
  const previous = Array.from({ length: right.length + 1 }, (_, index) => index);
  for (let i = 1; i <= left.length; i += 1) {
    let diagonal = previous[0];
    previous[0] = i;
    for (let j = 1; j <= right.length; j += 1) {
      const above = previous[j];
      previous[j] = Math.min(previous[j] + 1, previous[j - 1] + 1, diagonal + (left[i - 1] === right[j - 1] ? 0 : 1));
      diagonal = above;
    }
  }
  return previous[right.length];
}

/** Quote a list of paths for an error message, at most five of them. */
function listPaths(entries: Entry[]): string {
  const shown = entries.slice(0, 5).map((entry) => '"' + entry.path + '"').join(', ');
  return entries.length > 5 ? shown + ' and ' + (entries.length - 5) + ' more' : shown;
}

/**
 * Find one saved request of the project.
 *
 * Matching order: id; full path; name; collection and name ("Auth API/Login",
 * folders left out); the end of a path (such as "Tokens/Login"); then the
 * same four without regard to case.
 *
 * @param project - The project whose saved requests are searched.
 * @param ref - Id, name, or path.
 * @returns The saved request.
 * @throws Error with a readable message when nothing or more than one request matches.
 */
export function findSavedRequest(project: Project | null | undefined, ref: string): SavedRequest {
  const wanted = String(ref || '').trim();
  if (!wanted) throw new Error('Name a saved request: its name, id, or "Collection/Folder/Name" path.');
  const requests = project?.endpoints || [];
  const byId = requests.find((request) => request.id === wanted);
  if (byId) return byId;
  const entries: Entry[] = requests.map((request) => {
    const collection = (project?.collections || []).find((item) => item.id === request.collection_id);
    return {
      request,
      path: requestPath(project, request),
      short: [collection?.name, request.name || 'Untitled request'].filter(Boolean).join('/'),
    };
  });
  const lower = wanted.toLowerCase();
  const tests: Array<(entry: Entry) => boolean> = [
    (entry) => entry.path === wanted,
    (entry) => entry.request.name === wanted,
    (entry) => entry.short === wanted,
    (entry) => entry.path.endsWith('/' + wanted),
    (entry) => entry.path.toLowerCase() === lower,
    (entry) => String(entry.request.name || '').toLowerCase() === lower,
    (entry) => entry.short.toLowerCase() === lower,
    (entry) => entry.path.toLowerCase().endsWith('/' + lower),
  ];
  for (const matches of tests) {
    const found = entries.filter(matches);
    if (found.length === 1) return found[0].request;
    if (found.length > 1) {
      throw new Error('"' + wanted + '" matches ' + found.length + ' saved requests: ' + listPaths(found)
        + '. Use the full path or the request id.');
    }
  }
  const scored = entries
    .map((entry) => {
      const name = String(entry.request.name || '').toLowerCase();
      const score = Math.min(distance(lower, name), distance(lower, entry.path.toLowerCase()), distance(lower, entry.short.toLowerCase()));
      return { entry, score };
    })
    .filter((item) => item.score <= Math.max(2, Math.floor(wanted.length / 3)))
    .sort((left, right) => left.score - right.score)
    .slice(0, 3);
  const hint = scored.length ? ' Did you mean ' + scored.map((item) => '"' + item.entry.path + '"').join(', ') + '?' : '';
  return failNotFound(wanted, hint);
}

/** Throw the "not found" error. */
function failNotFound(wanted: string, hint: string): never {
  throw new Error('No saved request "' + wanted + '" in this project.' + hint);
}
