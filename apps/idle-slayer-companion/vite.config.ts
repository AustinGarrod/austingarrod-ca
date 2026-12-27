import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'
import { runtimeNoticesPlugin } from './scripts/runtime-notices.ts'
import { pwaPlugin } from './scripts/pwa.ts'
import { reportingBuildPlugin, reportingRelease, reportingCommit } from './scripts/reporting-build.ts'
import { resolveDeployment } from './deployment.ts'

const release = reportingRelease(process.cwd())
const deployment = resolveDeployment(process.env.COMPANION_DEPLOY_TARGET)
const title = 'Idle Slayer Companion | Ascension Map and Progress Tracker'
const description = 'Plan upgrades on the unofficial Idle Slayer Ascension Map. Track quests, achievements and crafting by hand or import a supported Windows Steam save locally.'
const image = 'https://austingarrod.ca/images/projects/idle-slayer-companion.webp'
const imageAlt = 'Idle Slayer Companion showing the Ascension Map and selected upgrade details.'
const author = { '@type': 'Person', '@id': 'https://austingarrod.ca/#person', name: 'Austin Garrod', url: 'https://austingarrod.ca/' }
const application = {
  '@context': 'https://schema.org', '@type': 'WebApplication', '@id': deployment.canonical + '#application',
  name: 'Idle Slayer Companion', url: deployment.canonical, description, image, applicationCategory: 'GameApplication',
  operatingSystem: 'Any modern web browser', isAccessibleForFree: true, author, creator: { '@id': author['@id'] },
}

export default defineConfig({
  base: deployment.base,
  define: { 'import.meta.env.VITE_COMPANION_TARGET': JSON.stringify(deployment.target), 'import.meta.env.VITE_REPORTING_RELEASE': JSON.stringify(release), 'import.meta.env.VITE_REPORTING_COMMIT': JSON.stringify(reportingCommit(process.cwd())) },
  build: { sourcemap: 'hidden' },
  plugins: [react(), runtimeNoticesPlugin(process.cwd()), reportingBuildPlugin(process.cwd(), release), pwaPlugin(process.cwd(), deployment), {
    name: 'companion-document-metadata',
    transformIndexHtml(html) {
      return html.replace('<!-- COMPANION_METADATA -->', [
        `<title>${title}</title>`,
        `<meta name="description" content="${description}">`,
        `<link rel="canonical" href="${deployment.canonical}">`,
        '<meta property="og:type" content="website">',
        `<meta property="og:title" content="${title}">`,
        `<meta property="og:url" content="${deployment.canonical}">`,
        `<meta property="og:description" content="${description}">`,
        `<meta property="og:image" content="${image}">`,
        '<meta property="og:image:type" content="image/webp">',
        '<meta property="og:image:width" content="1440">',
        '<meta property="og:image:height" content="1000">',
        `<meta property="og:image:alt" content="${imageAlt}">`,
        '<meta name="twitter:card" content="summary_large_image">',
        `<meta name="twitter:title" content="${title}">`,
        `<meta name="twitter:description" content="${description}">`,
        `<meta name="twitter:image" content="${image}">`,
        `<meta name="twitter:image:alt" content="${imageAlt}">`,
        ...(deployment.target === 'legacy-migration' ? ['<meta name="robots" content="noindex">'] : []),
        '<script type="application/ld+json">' + JSON.stringify(application).replace(/</g, '\\u003c') + '</script>',
      ].join('\n'))
    },
  }],
  server: {
    fs: {
      deny: [
        '.env',
        '.env.*',
        '*.{crt,pem}',
        '**/.git/**',
        '**/.local-game/**',
        '**/Idle Slayer_Data/**',
        '**/*.dll',
        '**/*.sav',
        '**/appmanifest_1353300.acf',
      ],
    },
  },
})
