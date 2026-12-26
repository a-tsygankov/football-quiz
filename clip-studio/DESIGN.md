# Clip Studio design contract

**Audience and task.** One question designer on a Windows laptop cuts episodes from authorized footage, then turns each into a quiz episode. The editor is a desktop tool first. Phone widths must stay usable for checking but are not where authoring happens.

**Identity.** Dark slate surfaces (`--bg #10161e`, `--panel #17212b`, `--edge #344454`), text `#eef3f6`, muted `#abb9c6` and the mint accent `#82ebbd` for primary actions and the brand line. Problems and masks use amber `#ffd9a8`, errors `#ffb9ad`. The system UI font is 14 px.

**Layout.** The page is one screen high. A tab row holds the four stages: Import, Cut clips, Quiz questions and Export. Switching only shows and hides, so the source, clips, filters and drafts stay. A header button hides the whole row and returns its height to the picture; the header then names the open stage. Cut clips has the picture, a 260 px sidebar with the clips and the filters under them, then the timeline and transport. The sidebar can be closed. Quiz questions puts the form beside two previews, one above the other: the question clip (the editor's player, with the filter and masks) and the answer video (unfiltered, with its own controls). Each says what it shows and where it differs from the saved clip. The answer is the clip with 2 s on each side or a chosen part of the same video; a wrong range is explained under it and blocks saving, and the typed value stays. Enlarge, or drawing a mask, gives the question clip the whole column. Under 900 px everything scrolls in one column and the question clip stays in view. The timeline stays, to pick clips. The tab row and sidebar states are remembered per browser.

**Filters.** The Preview filters switch, in the sidebar, or above the timeline while the sidebar is closed, changes the preview only and turns amber while off. Exports and quiz clips always use the chosen filters. The Export tab says which ones.

**Words.** Clip Studio says clip. Quiz Arena, pack files and server messages say episode.

**Quiz panel.** Pack choice comes first, then the episode (id, event, intro, reveal) beside the facts table, then question cards, masks and Save. Every question card shows the correct option from its fact, outlined in mint, next to three wrong-option inputs. Each input has a source badge (designer, or suggested plus its rule ids) and a Lock checkbox. Save stays disabled while the problems list names what is missing, in plain words. Render progress uses the editor's shared operation bar.

**Masks.** While drawing, the picture gets an amber dashed outline and a crosshair, and Esc cancels. Saved masks show as amber boxes numbered in drawing order. They dim outside their time range. Masks are optional and only hide what gives an answer away.

**New question.** A question always belongs to a fact, which holds its answer. New question offers every fact without one and adds the fact to the table if needed. One button per question jumps to it.

**Wrong options.** Suggested options show their rules as readable labels joined by a middle dot (for example "suggested: Same position · Same era"). Hovering shows each rule's description. A question's note line explains a failed lookup in plain words. While a lookup runs, the suggest buttons read "Looking up…" and are disabled. The difficulty hint appears only when it differs from the chosen difficulty. Giveaway warnings are muted text under the amber problems list, because they inform rather than block.

**AI helper.** It follows the ui-ai skill's states. **Idle** shows one button. **Running** shows an indeterminate spinner (static under reduced motion) with a plain estimate and a Cancel button. **Cancelled** says nothing changed. **Failed** shows the service's message, with Try again only when a retry can help; missing sign-in is permanent until the designer acts. **Done** shows a review list with the model and time: each suggestion with its confidence and evidence, and a Use button. Answer suggestions made before a fact or the wording changed are marked outdated in amber, not removed. No model reasoning or credentials are shown. Status lines use role=status and errors role=alert, so screen readers hear each change once.

**Engine.** A muted line under Import says where video is processed: in this browser, or in the local service and why. Browser renders use the same shared operation bar and phases as service renders.

**States.** No source, no active episode, a draft, ready to save, saving with progress, saved (with links to both clips and Quiz Arena), and a save error (the server's message). Drafts belong to their clip: they stay with it while it is trimmed or split, and survive reloads. The clip list, crop, filter and resolution are kept per video in the browser and come back, undoably, when the same video is opened again.
