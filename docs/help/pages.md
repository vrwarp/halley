---
topic: pages
title: Creating pages and page visibility
summary: How to add a new page, what each New Page option means, Public/Unlisted/Hidden visibility, changing a page URL, switching pages, and page errors.
reviewed: 4f277dc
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

![The "Create a new page" window with More options open](images/new-page.jpg)

![The page visibility choices, opened from the eye icon beside the page address above the preview](images/page-visibility.jpg)

Everything here happens inside a draft. A new page, a visibility change, or a new page URL only reaches the live website when the draft is published. Contributors cannot publish: they click **Review & submit…** (**Submit** on a phone) and then **Send for review**, and an editor publishes for them.

## Where to start a new page

You need a draft you can edit. Any of these opens the **Create a new page** form:

- The **Page** button (with a plus sign) at the far left of the bar above the preview. Tooltip: **Create a new page**.
- Click the page name in the bar above the preview, then **New page…** at the bottom of the list. If you typed something in **Filter pages…** that matches nothing, the button reads **New page "…"…** and the form opens with that text as the title.
- **Add a new page** in an empty chat.
- On a phone, in a draft you can edit: the **…** button (top right) then **New page…** (this item is not shown in a **Browse & Ask** chat or a read-only draft; start an edit first); or tap the page path in the top bar and use **New page…** at the bottom of **Switch page**; or **Add a new page** in the chat card.
- Or ask Halley in chat ("add a page for the spring retreat").

In **Browse & Ask** (read-only) chats, the **Page** button's tooltip is **Start an edit to create a new page**. Clicking it opens the **Start a website edit** dialog (with the note **Start an edit to create a new page on the site.**); once you confirm, the new-page form opens.

## The Create a new page form

- **Page title** (required). Example shown: **e.g., Spring Retreat**. This is the only thing you must fill in; **Section** and **Page URL** below it are filled in for you and can be left alone.
- **Section**: which part of the site the page lives under. It defaults to the section of the page you are looking at, otherwise **Top level (/)**.
- **Page URL**: built automatically from the section and title. Click **Edit** to type your own ending, then **Done**. It is cleaned up to lowercase letters, numbers, and hyphens, and stops following the title once you edit it by hand.
- **What's this page for? (optional)**: notes for Halley, such as dates, audience, and links. If left empty, Halley drafts starter content from the title.
- **More options (style, menu, visibility, hero photo)**, click to expand:
  - **Style like**: an existing page whose layout and look Halley should copy (pages in the same section are listed first, then **Other pages**), or **Blank page (site layout only)**. Either way, only the layout and look are borrowed: no text or pictures are copied from the other page, and Halley writes fresh content for the new one, so there is nothing to delete afterward.
  - **Who can find this page**: **Public** (already selected unless you change it), **Unlisted**, or **Hidden** (explained below). Seeing these choices does not mean the page is hidden.
  - **Navigation menu**: **Don't add to menu** (the default) or **Add to menu under…** followed by a list of your site's menu groups. **Add to menu under…** only appears when Halley can find menu groups on your site. The whole control is grayed out when visibility is **Hidden**, because hidden pages are never put in menus. The menu link is labeled with the page's title, whatever you type as its address; the address and the title are independent.
  - **Hero photo (optional)**: **Upload a hero photo** (images only).
- **Cancel** and **Create page**. **Create page** stays grayed out until there is a title and a valid Page URL, and while a photo is uploading.

Two notices can appear above the buttons:

- **Daily AI budget reached. Halley will still create the starter page right away, and you can add content later or ask an admin for extra budget.**
- **Halley is finishing another task. Your starter page will open right away, and Halley will write the content next.**

## Page URL error messages

Shown in a red box under the URL. Choose a different URL ending or section.

- **Enter a URL slug using letters or numbers.** The URL ending is empty after cleanup.
- **A page already exists at …** That address is taken. Click **Open existing page** to view it instead; that closes the form, so reopen it to try a different address.
- **This URL is already used by a generated page (/…).** The address belongs to a page the site builds automatically (for example, from a list of events).
- **This URL conflicts with an automatic page address (…).** The address falls inside a family of automatically built pages.
- **/… is a reserved site path.** or **Paths under … are reserved.** Kept for the site itself, for example /404, /robots.txt, and anything under /api, /assets, or /images.

## What happens after you click Create page

1. A starter page is created at once and Halley saves a restore point.
2. The preview jumps to the new page.
3. A card appears in the chat with the page title, its address (click it to open the page in the preview), and details such as **Unlisted** / **Hidden**, **Menu: …**, and **Styled like …**.
4. Halley writes the content. The card's status line moves through:
   - **Starter page created…**
   - **Up next — Halley will write this as soon as it finishes the current step** (Halley was busy)
   - **Writing page content…**
   - **Optimizing & adding hero photo…**
   - **Updating navigation menu…**

   The status line goes away once the page is written.

If something goes wrong, the card shows one of:

- **Daily AI budget reached. The page is created; Halley can write its content once there is budget again.** The starter page exists but Halley has not written it.
- **Halley couldn't finish writing this page**, or a specific reason such as **Halley restarted before finishing this page.**

In both cases, people who can edit the draft get two buttons on the card: **Try writing content again** (grayed out while your daily AI budget is still used up) and **Delete page**, which asks **Delete this page?** first. **Delete page** then removes the page and returns the preview to the home page if you were viewing the deleted page, and **Keep** leaves it. On a phone, the card is in the chat when the new page was your latest request; otherwise a notice **Page "…" needs attention** with a **Review** button opens these cards.

## Visibility: Public, Unlisted, Hidden

The app uses exactly these three labels and descriptions:

- **Public**: **Anyone can find it, including through search engines.**
- **Unlisted**: **Hidden from search engines and the sitemap, but it can still be linked from menus.**
- **Hidden**: **Hidden from search engines and the sitemap, and kept out of every menu. Only people with the link can visit it.**

Being in a menu and being findable in search are separate: a Public page need not be in a menu, and an Unlisted page can be. These settings matter only once a page is published: an unpublished draft and its preview can be opened only by signed-in team members, so search engines and the public cannot see it whatever the setting. None of these password-protects a page; anyone with the address can open it, whichever of the three is chosen. The only ways to make a page unreachable are to remove it (ask Halley) or not to publish it.

### Changing a page's visibility

- *Desktop*: click the eye icon just left of the page name in the bar above the preview (tooltip **Visibility: … — click to change**). The eye is always there on every page except the home page: a plain eye means Public, an eye with a line through it means Unlisted or Hidden. Or click the page name and choose **Change visibility** under **Current page**.
- *Phone*: there is no eye icon. Tap **…** (top right); under **Current page** tap the button showing the current visibility.
- A small panel headed **This page is currently …** (or unlisted / hidden) lists the three choices. Click one to apply it, or **Close**.
- Or ask Halley in chat.

The change is applied right away, a restore point is saved, and the preview reloads. Halley may then run a short automatic follow-up in the chat to clean up: after **Hidden**, it removes menu and footer links to the page; on sites that keep their own list of pages excluded from search, it updates that list. If Halley is busy it is queued; if your daily AI budget is used up it does not run, so ask Halley later.

Things that explain a missing or blocked control:

- *Home page*: the eye and pencil icons do not appear. The home page must stay public (**The homepage must stay public.**).
- *Read-only drafts* (someone else's draft, a published edit): the controls are not shown.
- **Browse & Ask**: clicking the eye opens **Start a website edit** with **Start an edit to change page visibility.**

## Changing a page's URL

The page address shown above the preview is not a box you can type in; clicking it opens the page list. The address is changed with the pencil beside it.

Click the pencil icon to the right of the page name (tooltip **Change page URL**), or **Change URL** under **Current page**. On a phone it is next to the visibility button in the **…** menu.

The **Change page URL** panel has **Section** and **Page URL**, shows old address → new address, and has **Cancel** and **Update URL**. Links elsewhere on the site that pointed to the old address are updated automatically, a restore point is saved, and the preview moves to the new address. Nothing is left at the old address: once the draft is published, anyone using the old address (a printed bulletin, an old email, another website) gets a page-not-found error. The app has no button for keeping the old address working. If it must, ask Halley in the chat whether it can add a redirect on your site, and test the old address after publishing.

Messages: **Enter a page URL.**, **Enter a different URL from the current one.**, and the same address errors as for new pages. The home page's address cannot be changed. In **Browse & Ask** you are asked to start an edit first (**Start an edit to change this page's URL.**).

## Moving between pages in the preview

- *Desktop*: click the page name in the bar above the preview (it reads **Home page** or the page address; tooltip ends **— click to switch pages**). Type in **Filter pages…** and click a page. Unlisted and Hidden pages carry a badge.
- *Phone*: tap the page path in the top bar to open **Switch page**.
- In Browse (how the preview starts) clicking links inside the preview follows them like a normal website. In Edit mode the website's own menu and links do not take you anywhere, because a click selects the thing instead; go back to Browse first: on a computer click **Done editing** above the preview (tooltip **Stop editing so links work again (Esc)**), on a phone tap **Browse**.
- Page links in Halley's replies and on new-page cards open that page in the preview.
- **Reload preview** (circular arrow) refreshes the page; **Desktop view**, **Tablet view**, and **Mobile view** at the far right change the preview width. These three are left out when the window is narrower than about 820 pixels: the preview is then about as narrow as a phone already, and fills its space.

## Common questions

**Are two versions of a page (for example English and Chinese) linked?**
No. Each page is separate; changing, reordering, or renaming one does nothing to the other. Ask Halley to make the same change on both.

**I created a page but it isn't on the website.**
It exists only in your draft. Click **Publish** when you are happy with it (contributors: click **Review & submit…**, or **Submit** on a phone, then **Send for review**, and an editor publishes).

**Why is my new page not in the menu?**
The default is **Don't add to menu**, so the page exists but nothing links to it; this is true in the preview as well as on the live site, and publishing does not change it. Ask Halley to add it to a menu, or choose **Add to menu under…** next time. Hidden pages can never be in a menu.

**How do I remove a page from the website?**
There is no delete button for an existing page. Ask Halley in the chat to remove it, and in the same message ask it to remove or repoint the links to that page on other pages and in the menu; removing a page does not fix those links automatically. Check the preview, then publish. If a link to the removed page is left behind, the publish checks stop the publish and name the broken link. The page disappears from the live site when that publish finishes. **Hidden** is not removal: the page stays reachable by its address.

**My new page is nearly empty and says "Unfinished page".**
That is the starter page; **Halley is writing this page…** is replaced when Halley finishes. A page still in this state cannot go live as a blank page: the publish checks stop the publish until the page has content or is deleted. If the card in the chat says Halley could not finish, use **Try writing content again** on the card.

**What is the difference between Unlisted and Hidden?**
Both are kept out of search engines. Unlisted may still be linked from your menus; Hidden is kept out of every menu and reached only by its direct link.

**Can I hide the home page?**
No. The home page must stay public, so its visibility and URL controls are not shown.

**The card says "Daily AI budget reached". Did I lose the page?**
No. The starter page was created. Use **Try writing content again** once budget is available (the next day, or after an admin grants more), or **Delete page**.

**Will changing a URL break links?**
Links within your site that pointed to the old address are updated for you. Links on other websites, in old emails, or in print will still point to the old address, which stops working once you publish. There is no built-in redirect; you can ask Halley whether one can be added on your site.

## Technical notes (only for users who ask)

- A URL ending is cleaned up as you type, not rejected: capitals become lowercase, accents and apostrophes are dropped, and anything else that is not a letter or number (spaces, underscores, punctuation) becomes a hyphen. It is cut at 80 characters.
- A starter page is a new `.astro` file under `src/pages/`, containing a placeholder section that Halley replaces.
- Unlisted and Hidden both set the page to "noindex"; on sites whose sitemap uses an exclusion filter, Halley also updates that filter.
- Each of these actions (create, visibility change, rename, delete) is recorded as its own commit on the draft branch.
