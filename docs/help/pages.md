---
topic: pages
title: Creating pages and page visibility
summary: How to add a new page, what each New Page option means, Public/Unlisted/Hidden visibility, renaming a page URL, switching pages, and page errors.
sources:
  - packages/web/src/components/NewPageModal.tsx
  - packages/web/src/components/NewPageCard.tsx
  - packages/web/src/components/PageToolbarControls.tsx
  - packages/web/src/components/PreviewToolbar.tsx
  - packages/web/src/lib/pageVisibility.ts
  - packages/web/src/pages/EditorPage.tsx
  - packages/workspace-runner/src/pages.ts
  - packages/workspace-runner/src/routes/pages.ts
  - packages/workspace-runner/src/pi-runtime.ts
  - packages/shared/src/protocol.ts
  - packages/control-plane/src/routes/workspace.ts
---

# Creating pages and page visibility

Everything here happens inside a draft. A new page, a visibility change or a new page address only reaches the live website when the draft is published.

## Where to start a new page

You need a draft you can edit. Any of these opens the **Create a new page** form:

- The **Page** button (with a plus sign) at the far left of the bar above the preview. Tooltip: **Create a new page**.
- Click the page name in the bar above the preview, then **New page…** at the bottom of the list. If you typed something in **Filter pages…** that matches nothing, the button reads **New page "your text"…** and the form opens with that text as the title.
- **Add a new page** under **Ready when you are.** in an empty chat.
- On a phone: the **…** button (top right) then **New page…**; or tap the page path in the top bar and use **New page…** at the bottom of **Switch Page**; or **Add a new page** in the chat card.
- Or simply ask Halley in chat ("add a page for the spring retreat"). Halley creates the same kind of starter page and then writes it.

In **Browse & Ask** (read-only) chats the **Page** button's tooltip is **Start an edit to create a new page**. Clicking it opens the **Start a website edit** dialog (with the note **Start an edit to create a new page on the site.**); once you confirm, the new-page form opens.

## The Create a new page form

- **Page title** (required). Example shown: **e.g., Spring Retreat**.
- **Section**: which part of the site the page lives under. It defaults to the section of the page you are looking at, otherwise **Top level (/)**.
- **Page URL**: built automatically from the section and title. Click **Edit** to type your own ending, then **Done**. Whatever you type is tidied up: lower case, accents removed, anything other than letters and numbers becomes a hyphen, and each part is cut at 80 characters. Once you edit it by hand it stops following the title.
- **What's this page for? (optional)**: notes for Halley, such as dates, audience and links. If left empty, Halley drafts welcoming starter content from the title and tells you what you may want to customise.
- **More options (style, menu, visibility, hero photo)**, click to expand:
  - **Style like**: an existing page whose layout and look Halley should copy (pages in the same section are listed first, then **Other pages**), or **Blank page (site layout only)**.
  - **Who can find this page**: **Public**, **Unlisted** or **Hidden** (explained below). If you choose anything other than Public, a small badge with that word shows on the collapsed **More options** row.
  - **Navigation menu**: **Don't add to menu** (the default) or **Add to menu under…** followed by a list of your site's menu groups. **Add to menu under…** only appears when Halley can find menu groups on your site. The whole control is greyed out when visibility is **Hidden**, because hidden pages are never put in menus.
  - **Hero photo (optional)**: **Upload a hero photo** (images only). It shows **Uploading photo…** while it uploads; remove it with the X.
- **Cancel** and **Create page**. **Create page** stays disabled until there is a title and a valid Page URL, and while a photo is uploading.

Two notices can appear above the buttons:

- **Daily AI budget reached — Halley will still create the starter page right away, and content can be added later or by asking an admin.**
- **Halley is finishing another task — your starter page will open right away and content writing will be queued next.**

## Page URL error messages

Shown in a red box under the URL; the page cannot be created until it is fixed.

- **Enter a URL slug using letters or numbers.** The URL ending is empty after tidying.
- **A page already exists at /…** That address is taken. Click **Open existing page** to view it instead.
- **This URL is already used by a generated page (/…).** The address belongs to a page the site builds automatically (for example from a list of events).
- **This URL conflicts with dynamic route …** The address falls inside a family of automatically built pages.
- **`/…` is a reserved site path.** or **Paths under `/…` are reserved.** Some addresses are kept for the site itself: /404, /500, /index, /robots.txt, the sitemap files, /favicon.ico, and anything under /api, /p, /assets, /images, /_astro, /__editor, /ws or /internal.

Choose a different URL ending or section.

## What happens after you click Create page

1. A starter page is created at once and Halley saves a restore point for it, so **Undo** can take it back.
2. The preview jumps to the new page.
3. A card appears in the chat with the page title, its address (click it to open the page in the preview), and badges such as **Unlisted** / **Hidden**, **Menu: group name** and **Styled like /page**.
4. Halley writes the content. The card's status line moves through:
   - **Starter page created…**
   - **Queued — Halley will write this after the current task** (Halley was busy)
   - **Writing page content…**
   - **Optimizing & adding hero photo…**
   - **Updating navigation menu…**
   - **Page ready**

If something goes wrong the card shows one of:

- **Daily AI budget reached — page created, content will need to be added later or ask an admin**. The starter page exists but Halley has not written it.
- **Halley could not finish writing this page**, or a specific reason such as **Workspace restarted before finishing this page.**

In both cases, people who can edit the draft get two buttons on the card: **Retry writing content** (disabled while your daily AI budget is still used up) and **Delete page**, which removes the page and returns the preview to the home page if you were on it. On a phone, a notice **Page "title" needs attention** with a **Review** button opens these cards.

## Visibility: Public, Unlisted, Hidden

The app uses exactly these three labels and descriptions:

- **Public**: **Anyone can find it, including through search engines.**
- **Unlisted**: **Hidden from search engines and the sitemap, but it can still be linked from menus.**
- **Hidden**: **Hidden from search engines and the sitemap, and kept out of every menu. Only people with the link can visit it.**

Being in a menu and being findable in search are separate things. A Public page does not have to be in a menu, and an Unlisted page can be. None of the three states password-protects a page: anyone with the address can open an Unlisted or Hidden page.

### Changing a page's visibility

- **Desktop**: click the eye icon just left of the page name in the bar above the preview (tooltip **Visibility: Public — click to change**; the eye has a line through it for Unlisted and Hidden). Or click the page name and choose **Change visibility** under **Current Page**.
- **Phone**: tap **…** (top right); under **Current Page** tap the button showing the current visibility.
- A small panel headed **This page is currently public** (or unlisted / hidden) lists the three choices. Click one to apply it, or **Cancel**.
- Or ask Halley in chat, for example "hide the volunteer page from search".

The change is applied straight away, a restore point is saved, and the preview reloads. Halley may then run a short automatic follow-up in the chat to tidy up: after **Hidden** it removes menu and footer links to the page; on sites that keep their own list of pages excluded from search, it updates that list. If Halley is busy this follow-up is queued; if your daily AI budget is used up it does not run, so ask Halley later to finish the tidy-up.

Things that explain a missing or blocked control:

- **Home page**: the eye and pencil icons do not appear. The home page must stay public (**The homepage must stay public.**).
- **Read-only drafts** (someone else's draft, a published edit): the controls are not shown.
- **Browse & Ask**: clicking the eye opens **Start a website edit** with **Start an edit to change page visibility.**

## Renaming a page's URL

Click the pencil icon to the right of the page name (tooltip **Rename URL**), or **Rename URL** under **Current Page**. On a phone it is next to the visibility button in the **…** menu.

The **Change page URL** panel has **Section** and **URL slug**, shows old address → new address, and has **Cancel** and **Update URL**. Links elsewhere on the site that pointed to the old address are updated automatically, a restore point is saved, and the preview moves to the new address.

Messages: **Enter a URL slug.**, **Enter a different path than the current URL.**, and the same address errors as for new pages. The home page's address cannot be changed. In Browse & Ask you are asked to start an edit first (**Start an edit to rename this page URL.**).

## Moving between pages in the preview

- **Desktop**: click the page name in the bar above the preview (it reads **Home Page** or the page address; tooltip ends **— click to switch pages**). Type in **Filter pages…** and click a page. Unlisted and Hidden pages carry a badge. **No matching pages.** means the filter matched nothing; **Loading pages…** means the list is still arriving.
- **Phone**: tap the page path in the top bar to open **Switch Page**.
- In **Browse** mode (toggle on the right of the preview bar; tooltip **Browse site links (Esc)**) clicking links inside the preview follows them like a normal website.
- Page links in Halley's replies and on new-page cards open that page in the preview.
- The circular-arrow button, **Reload preview**, refreshes the current page. The three icons at the far right, **Desktop view**, **Tablet view** and **Mobile view**, change the preview width.

## Common questions

**I created a page but it isn't on the website.**
It exists only in your draft. Click **Publish** when you are happy with it.

**Why is my new page not in the menu?**
The default is **Don't add to menu**. Ask Halley to add it to a menu, or choose **Add to menu under…** next time. Hidden pages can never be in a menu.

**I don't see "Add to menu under…".**
Halley could not detect menu groups on your site when the form opened. Create the page and ask Halley in chat to add it to the menu.

**What is the difference between Unlisted and Hidden?**
Both are kept out of search engines. Unlisted may still be linked from your menus; Hidden is kept out of every menu and reached only by its direct link.

**Can I hide the home page?**
No. The home page must stay public, so its visibility and rename controls are not shown.

**The card says "Daily AI budget reached". Did I lose the page?**
No. The starter page was created. Use **Retry writing content** once budget is available (the next day, or after an admin grants more), or **Delete page**.

**Can I undo creating a page?**
Yes. Use **Undo** in the top bar straight afterwards, or **Delete page** on the card if writing failed, or ask Halley to delete it.

**Will renaming a URL break links?**
Links within your site that pointed to the old address are updated for you. Links on other websites or in old emails will still point to the old address.

## Technical notes (only for users who ask)

- A starter page is a new `.astro` file under `src/pages/`, containing a placeholder section that Halley replaces.
- Unlisted and Hidden both set the page to "noindex"; on sites whose sitemap uses an exclusion filter, Halley also updates that filter.
- Each of these actions (create, visibility change, rename, delete) is recorded as its own commit on the draft branch.
