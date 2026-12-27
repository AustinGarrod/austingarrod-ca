import type { Project } from "./profile";

/** Cover high-density phones without falling back to the large source file. */
export function projectImages(project: Project) {
  const original = project.screenshot;
  if (!original) return [];
  return [400, 640, 880, 1200]
    .filter((width) => width < original.width)
    .concat(original.width)
    .map((width) => ({ width, name: `${project.slug}-${width}` }));
}
