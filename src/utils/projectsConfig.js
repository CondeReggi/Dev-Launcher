'use strict';

/**
 * Lookup de proyectos con soporte para "sistemas multi-repo": un proyecto puede
 * declarar `repos: [{ id, label, ...camposDeProyecto }]` (ej. frontend + backend
 * del mismo sistema en repos separados). Cada repo se direcciona con el id
 * compuesto `<padre>:<repo>` y se resuelve como un proyecto normal (los campos
 * del repo pisan los del padre, salvo `repos`), asi que todos los servicios que
 * buscan por id (VS, VS Code, CMD, git, environment, emulador, APK) funcionan
 * sin saber nada de repos.
 */
const projects = require('./localConfig').loadConfig('projects');

const REPO_SEP = ':';

function mergeRepo(parent, repo) {
  const { repos, ...base } = parent;
  return {
    ...base,
    ...repo,
    id: `${parent.id}${REPO_SEP}${repo.id}`,
    name: `${parent.name} · ${repo.label || repo.id}`,
    repoLabel: repo.label || repo.id,
    parentId: parent.id
  };
}

function repoEntries(parent) {
  return Array.isArray(parent.repos)
    ? parent.repos.filter(r => r && r.id).map(r => mergeRepo(parent, r))
    : [];
}

function findProject(id) {
  if (typeof id !== 'string') return undefined;
  const sep = id.indexOf(REPO_SEP);
  if (sep < 0) return projects.find(p => p.id === id);
  const parent = projects.find(p => p.id === id.slice(0, sep));
  if (!parent) return undefined;
  return repoEntries(parent).find(r => r.id === id);
}

module.exports = { projects, findProject, repoEntries };
