# English website preview, phase 1

This work starts from production `main` commit `2e259ff06075d8da9df6ab654881ca769edb1314` on the independent `en-preview` branch. Do not merge this branch into `main` or `staging` as part of preview publication.

## Preview publication

The existing Jekyll build and Pages project are reused. On `en-preview`, `npm run build:staging` builds for `https://en-preview.aks-official-staging.pages.dev`, disables production tracking and applies the existing noindex protections. `node scripts/deploy-staging.mjs` deploys only the current, committed branch to `aks-official-staging`; it checks the build's commit, branch and fixed English origin first. `staging-build.json` records these fields. GitHub's existing build workflow also runs on pushes to `en-preview`.

This branch does not change the Pages production branch, DNS, Railway, the AI testing branch, or the photo-library automation. Future photo data changes need to be brought into this branch explicitly; the existing automated sync continues to target `staging`.

## Language structure

- English pages set `lang: en` with their own title and description. Shared navigation, footer and metadata use `_data/locales.yml`.
- `_data/translations.yml` contains only existing pairs. It drives same-page language switching and reciprocal hreflang; a future English-only regional page can simply omit a pair.
- Catalog pages share `_includes/color-catalog.html`, `site.colors`, and the existing thumbnail manifests. UI labels live in `_data/color_ui.yml`.
- English color detail pages set `color_code`, so `_layouts/color-single.html` resolves names, material and all images from the original collection document. GTPU-0005 is the only translated detail in phase 1. Other cards link to their own Traditional Chinese detail and label this at the entry.
- The English sample uses the finite native scroll-snap gallery already accepted on `staging`, without importing AI integration or other staging changes.

## Content sources and scope

Home visuals and main sections follow `index.html`; Color PPF copy follows `pages/products/color-ppf/index.html`. Film material, dry-apply adhesive / dry installation, and protective properties use the existing product information. Color names, finishes, and installation photos use `_colors` and thumbnail data. No North American warranty term, dealer coverage, regional ranking, or public AI generation promise is introduced.

Delivered routes: `/en/`, `/en/products/color-ppf/`, `/en/colors/`, and `/en/colors/GTPU-0005/`.
