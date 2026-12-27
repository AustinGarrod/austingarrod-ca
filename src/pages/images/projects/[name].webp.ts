import { join } from "node:path";
import type { APIRoute, GetStaticPaths } from "astro";
import sharp from "sharp";
import { projects } from "@data/profile";
import { projectImages } from "@data/project-images";

export const getStaticPaths = (() => projects.flatMap((project) =>
  projectImages(project).map(({ name, width }) => ({
    params: { name },
    props: { source: project.screenshot!.path, width }
  }))
)) satisfies GetStaticPaths;

export const GET: APIRoute = async ({ props }) => {
  const image = await sharp(join(process.cwd(), "public", props.source))
    .resize({ width: props.width, withoutEnlargement: true })
    .webp({ quality: 82 })
    .toBuffer();
  return new Response(new Uint8Array(image), { headers: { "Content-Type": "image/webp" } });
};
