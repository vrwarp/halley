import { parseGoogleUrl, type GoogleResourceKind } from '@halley/shared';

export const GOOGLE_RESOURCES_SKILL_NAME = 'google-workspace-resources';

/**
 * Detects whether a conversation has any Google Workspace resources attached or referenced,
 * and returns the set of active resource kinds (`doc`, `sheet`, `slide`, `form`, `drive_file`).
 * When empty, the Google Workspace skill stays unloaded so normal editing turns pay zero token cost.
 */
export function detectActiveGoogleSkillKinds(inputs: {
  explicitKinds?: Iterable<GoogleResourceKind>;
  texts?: Iterable<string>;
}): Set<GoogleResourceKind> {
  const kinds = new Set<GoogleResourceKind>();
  if (inputs.explicitKinds) {
    for (const k of inputs.explicitKinds) {
      kinds.add(k);
    }
  }
  if (inputs.texts) {
    for (const text of inputs.texts) {
      for (const m of text.matchAll(/\[Google Resource \d+\]\s+kind=([a-z_]+)/g)) {
        const k = m[1] as GoogleResourceKind | undefined;
        if (k === 'doc' || k === 'sheet' || k === 'slide' || k === 'form' || k === 'drive_file') {
          kinds.add(k);
        }
      }
      for (const m of text.matchAll(/https?:\/\/[^\s<>"')]+/gi)) {
        const parsed = parseGoogleUrl(m[0]);
        if (parsed && parsed.supported) {
          kinds.add(parsed.kind);
        }
      }
    }
  }
  return kinds;
}

const COMMON_SKILL_HEADER = `# Skill: Google Workspace & Drive Resources (\`google-workspace-resources\`)

Halley pre-processes Google Docs, Sheets, Slides, Forms, and single Drive files **before** your turn begins:
- Each attached resource appears at the top of the user message as:
  \`[Google Resource N] kind=<doc|sheet|slide|form|drive_file> title="..." visibility=<public|private|closed|not_found|error> intent=<embed|extract|link> viewUrl="..."\`
- Followed by \`[Google Resource Detail]\` lines containing pre-validated \`embedUrl\`, \`embedHtml\`, \`stagedId\`, \`path\` (local file on disk), and \`contentPreview\`.

## Core Rules (All Google Resources)

1. **Honor the User's \`intent\` (\`embed\` vs \`extract\` vs \`link\`) and Prose Instructions:**
   - Explicit instructions in the user's message always win; otherwise follow \`intent=\`:
     - \`intent=embed\`: Embed the live Google viewer on the page so future edits in Google sync automatically.
     - \`intent=extract\`: Convert the downloaded/staged file (\`path=\` / \`contentPreview=\` / \`stagedId=\`) into native Astro markup or site assets.
     - \`intent=link\`: Add a clean external link or call-to-action button pointing to \`viewUrl\` (\`target="_blank" rel="noopener noreferrer"\`).
2. **Never Embed Private or Broken Links in an \`<iframe>\`:**
   - If \`visibility=private\`, \`not_found\`, or \`error\`, **never** render an \`<iframe>\` (visitors will see a Google sign-in wall or 404).
   - If the user chose \`intent=link\` for a private resource, render an external link to \`viewUrl\` and note in plain English that visitors will need Google permission / sign-in.
   - If the user asked to embed a \`private\` resource, explain warmly that the file is currently private in Google, remind them to set **Share → Anyone with the link (Viewer)** and click **Re-check access** on the chip, and do not add a broken iframe.
3. **Prefer the Site's Existing Embed Wrapper Component (e.g., \`EmbedFrame.astro\`):**
   - Before pasting a raw \`<iframe>\`, check if the repository has \`src/components/EmbedFrame.astro\` (or a similar wrapper).
   - If \`EmbedFrame.astro\` exists, import and use it so the embed matches the site's header bar, border radius, and "Open in new tab" link:
     \`\`\`astro
     <EmbedFrame
       src={embedUrl}
       openHref={viewUrl}
       title="Resource Title"
       heightClass="h-[640px]"
     />
     \`\`\`
   - Only fall back to the provided \`embedHtml\` \`<iframe>\` (wrapped in a clean \`rounded-2xl border border-stone-200 overflow-hidden bg-white\` container) when the site has no embed wrapper component.`;

const KIND_PLAYBOOKS: Record<GoogleResourceKind, string> = {
  doc: `## Google Docs (\`kind=doc\`)
- **When \`intent=extract\` (Import text / build page content from Doc):**
  - Halley has already exported the document as Markdown/text and saved it at \`path="..."\` (with the first 4,000 chars in \`contentPreview\`).
  - If \`contentPreview\` was truncated, call \`read\` on the exact \`path\` from \`[Google Resource Detail]\` to read the complete document.
  - Convert the document's headings, paragraphs, lists, quotes, and tables into clean, semantic Astro markup matching the site's typography and layout system — never dump raw unstyled Markdown into an \`.astro\` file, and preserve all factual content without abridgment.
- **When \`intent=embed\` (Embed live Google Doc):**
  - Use \`embedUrl\` (\`https://docs.google.com/document/d/{id}/preview\` or \`/pub?embedded=true\`) inside \`<EmbedFrame>\` (or a responsive iframe with \`heightClass="h-[680px]"\`) and set \`openHref={viewUrl}\`.`,

  sheet: `## Google Sheets (\`kind=sheet\`)
- **When \`intent=embed\` (Embed live spreadsheet):**
  - Always use the pre-built \`embedUrl\` (\`/spreadsheets/d/{id}/htmlembed\` with optional \`?gid=...\`) — never embed \`/edit\` or \`/view\` URLs (Google blocks or clutters them).
  - Recommended height: \`heightClass="h-[460px]"\` or \`h-[520px]\`, with \`openHref={viewUrl}\`.
- **When \`intent=extract\` (Import table into native responsive markup):**
  - Read the exported CSV at \`path="..."\` (or from \`contentPreview\`).
  - Render a mobile-friendly semantic HTML \`<table>\` (inside \`<div class="overflow-x-auto">\`) or a hairline-ruled schedule list (\`divide-y divide-stone-300 border-y border-stone-300\`) that reads cleanly on 390px phones without horizontal iframe scrollbars.`,

  slide: `## Google Slides (\`kind=slide\`)
- **When \`intent=embed\` (Interactive slide player):**
  - Use \`embedUrl\` (\`/presentation/d/{id}/embed?start=false&loop=false&delayms=3000\`).
  - If using \`<EmbedFrame>\`, pass \`heightClass="aspect-video w-full"\` or \`h-[480px]\` and \`openHref={viewUrl}\`.
  - If rendering an \`<iframe>\`, preserve \`allowfullscreen="true"\` and use a responsive 16:9 container (\`aspect-video w-full\`).
- **When \`intent=extract\` (Build section/page from slide text):**
  - Read the exported slide text outline from \`path="..."\` / \`contentPreview\` and structure each slide's key points into sections on the page.`,

  form: `## Google Forms (\`kind=form\`)
- **When \`intent=embed\` (Embedded registration / contact / survey form):**
  - Always use \`embedUrl\` ending in \`/viewform?embedded=true\` (Halley has already resolved any \`forms.gle\` shortlink to its canonical embeddable URL).
  - Use \`<EmbedFrame src={embedUrl} openHref={viewUrl} title="..." heightClass="h-[640px]" />\` (or \`h-[720px]\` for longer forms) so mobile visitors also have an easy "Open in new tab" fallback link.
  - If \`warnings\` notes that the form is **closed** (\`visibility=closed\`) or contains a **file-upload question** (which requires Google sign-in), mention that gently in your reply to the user.
- **When \`intent=link\`:**
  - Render a clear call-to-action button or link to \`viewUrl\` (\`target="_blank" rel="noopener noreferrer"\`).`,

  drive_file: `## Google Drive Single Files (\`kind=drive_file\`)
- **Drive Images (\`mime=image/*\` with \`stagedId\`):**
  - **NEVER** hotlink \`drive.google.com\` or \`drive.usercontent.google.com\` in an \`<img src>\` tag (Google throttles and blocks cross-origin hotlinked Drive images).
  - Always call \`process_image\` with the provided \`stagedId\` to optimize and save the photo as a \`.webp\` under \`public/images/...\` and reference it via the site's \`url('/images/...')\` helper.
- **Drive PDFs & Documents (\`mime=application/pdf\` or office files):**
  - **When \`intent=embed\`**: Embed the Drive preview viewer using \`embedUrl\` (\`https://drive.google.com/file/d/{id}/preview\`) via \`<EmbedFrame src={embedUrl} openHref={viewUrl} title="..." heightClass="h-[640px]" />\`.
  - **When \`intent=extract\` (Host file directly on the site)**: If the file was staged with a \`stagedId\`, call \`stage_to_public\` to copy a PDF into \`public/documents/<slug>.pdf\` and link/embed it locally via \`url('/documents/<slug>.pdf')\`, or extract its text from \`path="..."\` to build page content.
  - **When \`intent=link\`**: Add a clean download/view link to \`viewUrl\`.`,
};

/**
 * Builds the dynamic `google-workspace-resources` skill prompt tailored to the Google resource kinds
 * present in the conversation. Returns `undefined` when no Google resources are active.
 */
export function buildGoogleWorkspaceSkillPrompt(
  activeKinds: ReadonlySet<GoogleResourceKind>,
): string | undefined {
  if (activeKinds.size === 0) return undefined;
  const order: GoogleResourceKind[] = ['doc', 'sheet', 'slide', 'form', 'drive_file'];
  const sections = [COMMON_SKILL_HEADER];
  for (const kind of order) {
    if (activeKinds.has(kind)) {
      sections.push(KIND_PLAYBOOKS[kind]);
    }
  }
  sections.push(
    '## Hosting Files with `stage_to_public`\n- When `intent=extract` on a staged PDF or downloadable file (`stagedId` / `path="..."`) and the user wants visitors to download it directly from the site without relying on Google Drive, call the `stage_to_public` tool with `stagedId` and `destPath` (e.g., `public/documents/retreat-packet.pdf`) so it is tracked as a clean file mutation.',
  );
  return sections.join('\n\n');
}
