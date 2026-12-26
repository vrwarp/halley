---
topic: editing-in-preview
title: Editing directly in the preview
summary: Clicking things in the preview to edit text, links, images, style, and blocks; Edit this page, Browse vs. Edit; undo; and every "why can't I edit/delete/restyle this?" reason.
reviewed: 4f277dc
sources:
  - packages/workspace-runner/src/fonts.ts
  - packages/workspace-runner/src/font-skill.ts
  - packages/astro-dev-edit/src/client-bridge.ts
  - packages/astro-dev-edit/src/ast-classifier.ts
  - packages/astro-dev-edit/src/mutations.ts
  - packages/astro-dev-edit/src/serializer.ts
  - packages/astro-dev-edit/src/undo-stack.ts
  - packages/astro-dev-edit/src/compat.ts
  - packages/astro-dev-edit/src/style-presets.ts
  - packages/astro-dev-edit/src/images.ts
  - packages/astro-dev-edit/src/integration.ts
  - packages/workspace-runner/src/routes/editor.ts
  - packages/web/src/components/PreviewToolbar.tsx
  - packages/web/src/hooks/usePreviewBridge.ts
  - packages/web/src/pages/EditorPage.tsx
---

# Editing directly in the preview

![Edit mode with a paragraph selected: the amber Done editing button above the preview, the amber outline around it, and the dark floating bar](images/edit-selected-text.jpg)

![The three-dots menu on the floating bar, with add, duplicate, move, and delete](images/edit-more-menu.jpg)

The preview is a live copy of your draft. In **Edit** mode you can click a piece of the page and change it yourself, without asking Halley in chat. Simple, fixed content (a heading, a paragraph, a link, or a photo) can be edited this way. Anything the site builds automatically cannot; for those, select the piece and press **Ask AI**.

While Edit is on, the button above the preview reads **Done editing** and is filled amber, and the preview has an amber outline (on a phone, the **Edit** button shows a small amber dot instead). These only mean Edit mode is on, not that anything is wrong.

Icons on the preview's floating bar (never in the chat):

- Chain icon: a link (**Link** among the formatting buttons, or **Edit link**), not a lock.
- **Aa** icon: text formatting (**Format** on the bar; among the formatting buttons it opens **Font, size & color**). It is not spell check, and choosing something there changes the draft.
- Pencil icon: **Edit text** on a phone or tablet, and **Edit alt text** (a photo's description) in the **⋯** menu. A pencil never crops or replaces a photo.

## Browse and Edit

The preview works in one of two ways. In *Browse* it behaves like the real site: clicking a link goes to that page. In *Edit*, clicking selects things instead of following links.

On a computer the button **Edit this page** is above the preview, just after the page name and **Reload preview** (tooltip **Edit page directly (E)**). Click it to turn Edit on. The button then reads **Done editing** and is filled amber (tooltip **Stop editing so links work again (Esc)**), and the preview gets an amber outline. Click **Done editing** to go back to Browse. In a narrow window the same button reads only *Edit* or *Done*. There is no separate **Browse** button on a computer.

The preview always starts in Browse. On a computer, press E to switch to Edit and Esc to go back (when you are not typing in a box). With something selected in the page, Esc first closes what is open there (a panel, then the selection); press it once more to leave Edit. If the page list, the visibility choices, or the **Change page URL** panel is open, Esc closes that first and Edit stays on. In Edit mode on a computer, hold Ctrl or Cmd while clicking a link to follow it.

- *Phone*: the top bar has a two-button switch, **Browse** and **Edit**, only on drafts you can edit. **Edit** turns amber with a dot while it is on.
- **Browse & Ask** conversations (computer): clicking **Edit this page** (tooltip **Start an edit to edit this page directly**) opens the start-an-edit prompt with the note **Start a draft to edit text directly on the page.** Once the edit is started, the preview switches to Edit.
- *View-only drafts*: the button is not shown and the preview stays in Browse.

### Clicking text or a picture while in Browse

![Browse, just after clicking a paragraph: a dashed outline around it and the small dark bar with Edit it and Ask AI; the Edit this page button is above the preview](images/browse-click-offer.jpg)

In a draft you can edit, clicking plain text or a picture in Browse does not change anything by itself. It puts a dashed outline around that piece and shows a small dark bar asking **Change this …?** (heading, text, picture, list item, quote, or caption), with:

- **Edit it** (tooltip **Switch to Edit and change this**): turns Edit on with that piece selected. On a computer, plain text gets the text cursor where you clicked, so you can type right away; on a phone tap **Edit text** next.
- **Ask AI** (tooltip **Ask AI about this**): attaches the piece to your chat message, the same as **Ask AI** in Edit mode. The preview stays in Browse.
- An X (tooltip **Close (Esc)**). Esc, a click somewhere else, or scrolling the piece out of sight also close it, and so does double-clicking a word to select it.

On a phone the bar sits at the bottom of the screen. Links, buttons, and form fields work as on the real site and never show it. It is not shown in view-only drafts or in **Browse & Ask** conversations.

## Selecting something

Click (or tap) anything in Edit mode. An outline appears around it with a small dark toolbar beside it. The outline is only the editor's selection marker (amber or gray; blue while you are typing in text); it is not part of the page and does not mean the thing is a link. On a phone the same buttons are on that toolbar, with a few moved into **⋯**; **Style** is its own button there too. The toolbar starts with a label saying what it is (**Heading**, **Text**, **Link**, **Button**, **Image**, **List item**, **Section**, and so on) and may show:

- **Parent** (tooltip **Select parent**): selects the larger piece that contains this one. Useful when you clicked a word but want the whole card.
- **Format**, **Edit link**, **Replace**, **Alt text**, **Style**, and a **⋯** button (tooltip **Block actions**): shown only when that kind of change is possible here.
- **Ask AI**: always shown.
- An X (tooltip **Close selection (Esc)**).

Two small tags can appear next to the label:

- **Shared** (tooltip **Shared across pages**): this piece lives in a shared part of the site, such as the header or a reusable block. Menus show **Shared · … updates across all pages**; a change here changes every page that uses it. To check where a piece lives, hover the label at the start of the toolbar on a computer: the tooltip begins with the name of the file it comes from, which is the page's own file for page content and a shared file for headers, footers, and reusable blocks.
- **Repeated** (tooltip **Repeated list item — text and style edits apply across this list**): this piece is produced once per item of a list.

## Editing text

- *Desktop*: click directly on plain text and a text cursor appears; just type. *Phone*: tap the text, then tap **Edit text**; tap **Done** when finished. A tablet held wide enough shows the computer layout, so tap straight on the text; if a tablet shows the phone layout, look for **Edit text**.
- Enter adds a line break inside the same block; it does not start a new paragraph (use **Add block below** for that).
- Highlight some words (or, on a computer, press **Format**; a phone has no **Format** button, the buttons appear after **Edit text**) to show the formatting buttons: **Bold (Cmd+B)**, **Italic (Cmd+I)**, **Underline (Cmd+U)**, **Strikethrough**, **Inline code**, **Font, size & color** (only if the site has style choices set up), and **Link** (**Add or edit link (Cmd+K)**). Ctrl works in place of Cmd.
- Pasted text keeps only simple formatting (bold, italic, links, line breaks).
- Your edit is saved when you click somewhere else, press Esc, press Ctrl/Cmd+S, or tap **Done**. A small message says **Saved** with an **Undo** button; changes made in the **Style** panel show it too. Using a toolbar action such as **Add block below** while text is still open saves that text first; the only thing that drops an open text edit is Halley starting to work.

## Links

- For a link inside text: highlight the words, press **Link**, then pick a page from the list or type an address in **Search pages or paste https://...**. Check **Open in new tab** if wanted. **Apply** saves; **Remove link** removes it.
- A button's wording and where it goes are two separate things, and neither follows the other: changing the link (for example, to a new Google Form) does not change the words on the button, and the words never update from a form's or page's name. Type the new wording yourself. Pointing a button at a new form or page does nothing to the old one: the old Google Form and the answers already in it stay as they are in Google.
- For a link or button selected as a whole: press **Edit link** (shown as **URL** on a phone) to change where it goes, pick a page or paste an address, and press **Apply**. On a phone the panel's **Done** saves the address too. When a link cannot be changed this way, the **Edit link** button is simply not on the toolbar; ask Halley instead.

## Images

- **Replace** opens **Replace photo**: choose from the site's photo library (**Search library photos...**) or press **Upload photo**. Uploads may be up to 20 MB; a file that is too big shows **Image exceeds 20 MB limit**. An uploaded photo is not stored exactly as sent: it is turned the right way up, converted to a web-friendly format, and made smaller if it is wider than 2,400 pixels, so large camera photos are fine to upload.
- If clicking a picture does nothing or **Replace** is missing (other buttons such as **Style** or **⋯** may still be there): check that Edit is switched on (the button above the preview reads **Done editing**), that the draft is yours to edit, and that Halley is not in the middle of a change (direct editing pauses while Halley works). A picture the site chooses automatically also has no **Replace**; ask Halley to change it.
- **Alt text** (on a phone: **⋯** → **Edit alt text**) sets the description read by screen readers. **Save** or **Cancel**; on a phone **Done** saves as well.
- Replacing or deleting a picture changes the page only. The old picture file stays in the site's photo library, and the old page stays live until you publish. If a picture must be gone entirely, ask Halley to delete the file as well, then publish.
- **Style** on an image offers **Photo focus (crop protection)**: **Top**, **Center**, **Bottom**, **Left**, **Right**, which chooses the part of the photo that stays visible when it is cropped. Until you choose, the middle of the photo is kept. There is no freehand crop tool.

## Style

**Style** opens a panel with whichever of these apply to the selected piece:

- **Font**, text size (**−** and **+**, or pick from the **Text size** list), and **Color** swatches. Only the choices set up for this site are offered; **Default** means "use the site's normal look". A swatch that would be hard to read is marked **Low contrast**. A text size you choose applies at every screen width, phones included; it replaces any separate phone or computer sizes the text had.
- **Align** (left, center, right) and **Spacing** (**Tight**, **Auto**, **Wide**).
- **Reset** removes the font, size, and color choices you made.

To style only a few words, highlight them while editing and use **Font, size & color**. With nothing highlighted you get **Highlight text to style specific words**.

### Adding a font to the site

The **Font** choices are the ones already on the site. To add another, ask Halley in the chat, in one of these ways:

- *Say its name or send a link.* Halley can add any font on Google Fonts (fonts.google.com). Copy the link of the font's page into the chat, or just type "add the font Lora".
- *Attach the font file*, for a font your organization owns: in the chat, **Add**, then **Photo or file**, and pick the .woff2, .woff, .ttf, or .otf file. Attach the regular, bold, and italic files together if you have them. A font file over 4 MB is refused, because every visitor would have to download it; Halley can suggest a similar one from Google Fonts.
- *Describe the look you want* ("something more elegant for headings"), and Halley suggests a few.

Adding a font does not change any text by itself. Say where to use it (all headings, the whole site, or one piece of text), or pick it yourself afterward under **Font**. Like every change, it is live only after you publish.

*Chinese:* Simplified and Traditional Chinese use separate fonts, so tell Halley which one the page is in. Chinese fonts are large, so Halley loads them only on the pages that need them, and they do not appear under **Font**; ask Halley to use one.

## Adding, duplicating, moving, and deleting

The **⋯** button opens the menu below. On a phone, use **⋯** right after tapping the piece; once you tap **Edit text** the toolbar shows only text tools until you tap **Done**.

- **Add block below** → **Paragraph**, **Heading**, **List item**, or **Image…**. Inside a list only **List item** is offered; elsewhere **Paragraph**, **Heading**, and **Image…**. The new block appears with placeholder text (**New paragraph**, **New heading**, **New list item**) ready to type over.
- **Duplicate** (Ctrl/Cmd+D): places a copy right after the original on the same page and uses the same photo file, so its picture is never broken. To copy a block to another page, ask Halley.
- **Move up** / **Move down**: swaps the piece with its neighbor. This is the only way to move things yourself; there are no handles and nothing can be dragged. To move a whole block rather than one line of it, press **Parent** until the block is outlined, then move it.
- **Delete**: removes the whole selected piece and everything inside it. If a larger box was selected (after **Parent**, or by clicking its edge), its heading, text, and pictures all go. Check the outline before deleting, and use **Undo** right away if too much went.

Grayed-out entries are not possible for this piece (see below). Choices under **Add block below** that do not fit are left out, not grayed out: inside a list you will not see **Heading** at all. To put a heading after a list, press **Parent** until the whole list is selected, then use **Add block below**.

## Ask AI about a selection

Press **Ask AI** (on a phone it may read **Ask AI to edit**). The selection closes, any text edit in progress is saved, and a chip for that piece is attached to your chat message; on a phone the chat opens. The chip shows the kind of piece followed by its text (for example, "Heading: Welcome"), with an X to remove it if it selected a larger section than you meant.

The selection only tells Halley which piece you are pointing at—Halley can still read the rest of the page and site, so you can select one thing and ask about another. If you had words highlighted, the chip carries just those words. Because a chip includes only the first few lines of a long piece, select the exact row, cell, or line you mean inside a big table or section.

In Browse, clicking text or a picture attaches nothing by itself; use **Ask AI** on the small bar that appears (see "Clicking text or a picture while in Browse"). On a computer, you can also circle or point at something on a picture of the page with **Screenshot preview** (see the `chat-and-editor` topic).

## Undo and redo

- Press **Undo** on the **Saved** message, or Ctrl/Cmd+Z. Redo is Ctrl/Cmd+Shift+Z or Ctrl/Cmd+Y. You see **Undid: …** or **Redid: …**, with a button to reverse it.
- While typing in a text box, Ctrl/Cmd+Z undoes your typing first.
- Up to 40 direct edits are remembered. Several style tweaks made in one visit to the Style panel count as one step.
- **Undo last change** in the top bar (shortened to **Undo** in a narrower window) is a different undo: it steps back one restore point. It works on direct edits too. Direct edits made within a few seconds of each other can end up in the same restore point and be taken back together; for a single small step use the **Undo** on the **Saved** message or Ctrl/Cmd+Z.
- This undo covers only your own direct edits. Once Halley starts changing files, the list is cleared; to go further back use **Version history** in the top bar.
- **Nothing to undo** / **Nothing to redo**: there is no step left.
- **This page changed since this edit. Use Version history to restore an earlier version.**: something else changed that page afterward, so the step can't safely be reversed.
- **This page changed after you undid this edit, so it can't be redone.**: same, for redo.
- **Undid: … (on another page)**: the step you reversed was on a page you are not looking at.

## Why can't I edit this?

The editor only changes content that is written out plainly in the page. If a button is missing or grayed out, one of the reasons below applies. Where each reason is shown: for text that will not accept typing, hover the label at the start of the toolbar (e.g., **Heading**) on a computer and the tooltip ends with the reason. That tooltip explains text only. For add, duplicate, move, and delete, the reason is written inside the **⋯** menu next to the grayed-out entry. For font, size, and color it is inside the **Style** panel. A missing **Replace**, **Edit link**, or **Style** button gives no reason on screen; the lists below say what it means. In almost every case the fix is the same: select the piece and press **Ask AI**, then say what you want changed.

### Text won't become editable (no cursor, no Format button)

| Message | What it means | What to do |
|---|---|---|
| **Contains dynamic content** | Some or all of this text is filled in automatically (from a list, a setting, or a data file). | Ask Halley. |
| **Contains other page blocks** | The piece holds other blocks (a card with a heading and a paragraph, say), not just text. | Click the inner text itself, or ask Halley. |
| **Contains a dynamic link or style inside this text** | A link or styled word inside this text is generated automatically. | Ask Halley. |
| **Contains automatically inserted content** / **Content is inserted automatically** | The content is injected from elsewhere rather than typed into the page. | Ask Halley. |
| **Reusable block (…)** | This is a reusable building block, not plain page content. | Click plain text inside it if there is any; otherwise ask Halley. |
| **Graphic or icon — ask Halley to change it** | It is an icon or drawing. | Ask Halley to change the icon. |
| **Contains no editable text** | It has no text inside (an image, a divider). Image, style, and block tools may still be offered. | Use those tools or ask Halley. |
| **Contains content that can't be edited directly**, **Could not locate this item in the page**, **Could not check this item** | The editor could not figure out exactly where this piece sits in the page. | Click again or reload the preview; if it persists, ask Halley. |
| **Protected path** | It belongs to a protected part of the project. | Ask Halley. |
| **Direct editing is disabled: this site uses Astro …, but the editor supports Astro 5.x. Ask Halley to make the change instead.** (or a similar message about a version difference) | Direct editing is switched off for the whole site because of a version mismatch. | Ask Halley for every change; tell your site admin. |

If you try to save anyway you may see **Cannot edit this directly: …** followed by one of the reasons above.

### Link or image can't be changed

- No **Edit link** button, or **This link is generated automatically — ask Halley to edit it.**: the destination is worked out automatically.
- No **Replace** button, or **This image is set automatically — ask Halley to replace it.**: the picture is chosen automatically.
- No **Alt text** button, or **This image description is set automatically — ask Halley to edit it.**: the description is filled in automatically.
- **Invalid link URL** / **Invalid image URL**: the address typed isn't acceptable; pick a page from the list or paste a full https:// address.
- **Selected item is not an image.**: the selection isn't a plain picture; ask Halley.
- **Missing image file**, **Empty image file**, **Photo upload failed**, **Could not upload the image.**, **Network error uploading photo**: the upload didn't go through; try again.

### Style can't be changed

Color swatches and font choices are never grayed out: a choice is either offered, shown as locked (described below), or the whole group is absent. Only the **−** and **+** size buttons turn gray, at the smallest and largest size.

- No **Style** button, or **Dynamic styles — ask Halley to restyle** (or **Styles for this item cannot be edited directly — ask Halley.**): this piece's look is worked out automatically.
- For font and text size, a locked choice shows as a row reading **Set by page styles** with a lock and an **Ask AI** button (the wording shown is *Set by page styles*, not *Locked*). For color only, the word **Locked** appears beside **Color**. Either way, the font, size, or color is fixed by the page's own design rules. This lock is only about styling: it does not stop you from editing the words, and it is never something a colleague switched on (nobody can lock a piece of a page). Press that **Ask AI** button. The matching messages are **Font is set by the page stylesheet — ask Halley to update it.**, **Text size is set by the page stylesheet — ask Halley to update it.**, and **Text color is set by the page stylesheet — ask Halley to update it.**
- **Font cannot be changed on this container — select a text element.** / **Text size cannot be changed on this container — select a text element.** / **Text color cannot be changed on this container — select a text element.**: select the text itself rather than the box around it.
- No font, size, or color choices at all: the site has none set up. Ask Halley.

### Can't add, duplicate, move, or delete

| Message | What it means | What to do |
|---|---|---|
| The **⋯** menu shows only **Repeated list item**: "Text & style changes apply across this list. Adding, moving, or deleting items is managed by Halley." (also **Repeated list item — ask Halley to add, reorder, or remove items**) | The item is produced from a list or shown only under a condition. | Press **Ask AI to add or reorder…** in that panel. |
| **Required page title** next to a grayed-out **Delete** (**Cannot delete the page's main heading**) | Every page needs its one main heading. | Edit its text instead. |
| **Shared layout area — ask Halley for layout changes** | This box is where each page's own content is poured into a shared layout; **Duplicate** and **Delete** are off. | Ask Halley. |
| **Reusable component — ask Halley to add, move, or delete this** | A reusable building block. | Ask Halley. |
| **Protected page layout element** | The page's main frame (header, footer, navigation, main area) can't be duplicated, moved, or deleted. | Ask Halley. |
| **Top-level page element** | The outermost piece of the page. | Select something inside it, or ask Halley. |
| **Inline text element — edit text directly** | A word or phrase inside a sentence (bold text, an in-sentence link). | Edit the sentence's text. |
| **Graphic or icon — ask Halley to change it** | An icon. | Ask Halley. |
| **Move up** / **Move down** grayed out (**Cannot move … here — ask Halley to reorder.**, **Cannot move this …**, **Could not locate the neighboring item — ask Halley to reorder.**) | There is no neighbor on that side, or the neighbor is generated automatically. | Ask Halley to reorder. |
| **Add block below** grayed out (**Cannot add … directly inside …**) | New blocks can't go here (inside a sentence, a table, a picture group, etc.). | Select a larger piece with **Parent**, or ask Halley. |
| **Cannot duplicate this element** / **Cannot delete this element** | A catch-all refusal. | Ask Halley. |

### Refused or lost while saving

- **Halley is updating files — you can still ask about this** / **Halley is editing this page…**: Halley is changing the site's files at that moment, so direct editing is paused and an unfinished text edit is discarded. Try again a moment later. Direct edits made while Halley is only thinking or writing its reply are saved normally.
- **This text was updated elsewhere — refreshing…**, **This page changed since you started editing. Select it again to refresh.**, **This page changed since you selected this item. Select it again to refresh.**, **This page changed and this item could not be matched safely. Select it again to refresh.**: the page changed underneath you (usually Halley or another edit). Your change was not saved; click the piece again and repeat it.
- **This edit could not be saved because it would break the page.**, **This edit could not be saved because the page could not be read safely.**, **This edit changed the page structure unexpectedly and could not be saved.**, **This edit changed the page structure around this item and could not be saved.**, **This edit could not be saved safely because part of the page was left incomplete.**: the editor checked the result, found it would break the page, and put things back. Ask Halley to make the change.
- **This … could not be matched cleanly in the page — ask Halley to edit it.**: the editor can't tell where this piece starts and ends.
- **This draft is read-only**: you can't edit this draft.
- **Element not found at …**, **File not found: …**, **Only .astro files can be edited directly**, **.github/\*\* is protected**, **Invalid file path**, **Invalid source location**: the piece is gone or isn't editable page content. Reload the preview; otherwise ask Halley.
- **Network error while saving**, **Could not save edit**, **Could not apply change**, **Could not undo**, **Could not redo**: a connection problem; try again.

## Common questions

**Why does clicking a link not take me anywhere?**
You are in Edit mode, where clicks select things. Click **Done editing** above the preview (or press Esc; on a phone tap **Browse**), or Ctrl/Cmd-click the link on a computer.

**I clicked some text and nothing lets me type. Why?**
First check the basics: Edit is switched on (the button above the preview reads **Done editing**; on a phone **Edit** is amber), the draft is yours to edit (no **Read-only** badge in the top bar), and Halley is not busy (no amber working bar). If those are fine, that text is filled in automatically or contains other blocks. Hover the label on the toolbar to see the reason, then press **Ask AI** and describe the change.

**Why is the Edit this page button missing?**
The draft is view-only for you, or (on a phone, where the switch reads **Browse** and **Edit**) you are in a conversation that can't edit yet. In a Browse & Ask conversation on a computer, clicking **Edit this page** offers to start an edit first.

**I clicked some text and a small bar asked "Change this text?". What is that?**
You were in Browse, where a click on text or a picture offers the two ways to change it: **Edit it** switches to Edit with that piece selected, and **Ask AI** attaches it to your chat message. Press the X or click elsewhere if you were only looking.

**I changed the header on one page and it changed everywhere.**
Pieces tagged **Shared** are used by many pages, so one edit updates them all. **Undo** takes the change back everywhere, including on the page where you wanted it (the **Saved** message with its **Undo** button only shows for a few seconds; after that use **Undo last change** in the top bar). To have one page differ from the rest, ask Halley to give that page its own version.

**How do I add a person, event, or card to a list of them?**
Select one item (press **Parent** until the whole card is outlined) and press **⋯**. If the menu offers **Duplicate**, the list is written out by hand: duplicate a card, then edit the copy, and use **Move up** / **Move down** to place it. If it shows **Repeated list item** instead, the list is built from one template: press **Ask AI to add or reorder…** and say what to add and where. You cannot tell which kind it is without looking at the menu.

**I edited one item in a list and they all changed.**
Items tagged **Repeated** come from one template, so text and style edits apply to every item. Ask Halley to change a single item.

**Why can't I delete the big heading?**
It is the page's only main heading, marked **Required page title**. Change its wording instead, or ask Halley.

**Can I pick any color or font?**
Only the choices set up for this site are offered. Ask Halley to add another font or color, and it is offered from then on.

**How do I add a new font?**
Tell Halley its name, send a link from fonts.google.com, or attach the font file in the chat. Then say where to use it.

**Why is Duplicate grayed out?**
The piece is a reusable building block, part of the page's main frame, or a few words inside a sentence. Ask Halley to copy it. (Items of a repeated list do not show **Duplicate** at all; they show **Ask AI to add or reorder…**.)

**How do I add a new paragraph?**
Select the block above where you want it, press **⋯**, then **Add block below** → **Paragraph**. If the block above is a bullet in a list, only **List item** is offered: press **Parent** until the whole list is outlined and add the paragraph below that. Pressing Enter while typing only adds a line break.

**My edit disappeared while Halley was working.**
Direct editing pauses while Halley updates files, and an unfinished text edit is discarded. Redo it once Halley has finished.

**Are direct edits published right away?**
No. They change your draft only, like any other change, until you publish.

## Technical notes (only for users who ask)

- Bold writes a `strong` tag, Italic `em`, Underline `u`, Strikethrough `s`. Existing `b`, `i`, `del`, and `strike` tags are recognized and removed when toggled off.
- Text is editable only when the element's content in the `.astro` source is static text plus simple inline tags (`strong`, `em`, `u`, `s`, `code`, `small`, `sup`, `sub`, `br`, `span`, `a`); expressions in braces, components, `set:html`/`set:text`/`is:raw`, and SVG are excluded.
- **Shared** means the source file is under `src/components/` or `src/layouts/`. **Repeated** means the element sits inside a `{...}` expression (loop or conditional).
- Style changes add or remove preset utility classes; presets come from the site's `.halley.json` or are discovered from its theme. Elements using `class:list`, spread attributes, or a computed `class` cannot be restyled directly.
- Internal links are written with the site's `url()` helper where the page uses it.
- A photo uploaded through **Replace photo** is re-encoded to WebP (quality 84), auto-rotated from its EXIF data, stripped of metadata, and capped at 2400px wide; SVG and GIF files are kept as they are.
- Hovering the toolbar label shows `file:line` followed by the classifier's reason when there is one.
- Uploaded photos are saved under `public/images/` (next to the photo being replaced, or `public/images/uploads`) and are never written over an existing file.
- Every save is re-compiled and structurally checked before it is written; a failing check rejects the edit.
- Direct editing requires Astro 5.x and a matching compiler major version.
