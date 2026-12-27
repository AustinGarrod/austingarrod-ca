import type { Project } from "./profile";

/** Smaller renditions of the same public image. The original is the full-size fallback. */
export function projectImages(project: Project) {
  const original = project.screenshot;
  if (!original) return [];
  return [400, 640, 880]
    .filter((width) => width < original.width)
    .map((width) => ({ width, name: `${project.slug}-${width}` }));
}
