# Clip Studio design contract

**Audience and task.** One question designer on a Windows laptop cuts episodes from authorized footage, then turns each into a quiz episode. The editor is a desktop tool first. Phone widths must stay usable for checking but are not where authoring happens.

**Identity.** Dark navy surfaces (`--bg #06111c`, `--panel #0b1927`, `--edge #233a4d`), text `#eef3f6`, muted `#a9b8c6` and the mint accent `#7df3c1`: filled for the one main action of a screen and the open stage, outlined for the action next to it and for what is selected. Cards have 8 px corners. Problems and masks use amber `#ffd9a8`, errors `#ffb9ad`. The system UI font is 14 px. Icons are line drawings in one inline sprite; a button with only an icon has an accessible name.

**Layout.** The screens follow the owner's two mocks, Timeline Studio and Quiz Pairing, and the header shows those names in mint. Four steps lead through the work: Import, Cut clips, Quiz questions and Export. Switching only shows and hides, so the source, clips, filters and drafts stay. A header button hides the steps and returns their height to the picture.

Cut clips is one screen high. The picture carries its own controls (play, time, sound, full screen, seek), which fade while it plays. Beside it a card lists the clips with thumbnail, times, a Filtered badge, a play button and a menu, with the filters at its foot; the card can be closed. Below come the timeline with its zoom slider and one row of steps, marks and Keep as clip. Rarer tools (fine scrub, keep entire source) are in that row's menu.

Quiz questions scrolls. The pack, clip and draft state are on top. Then the question clip and the answer video sit side by side; the question card has the filmstrip to choose and trim clips, the answer card has the answer's controls, source, start and end in a mint frame. Below is one question at a time, its wording on the left and its four answers on the right. The bar with the question steps, New question, Discard changes and Save stays at the bottom edge. Clip details and facts, the AI helper, masks, and preview and publish are sections under it that open and close. While a mask is drawn, the question clip gets the whole width. Under 900 px everything is one column. The steps and the clip list's state are remembered per browser.

**Answer video.** It is the clip with 2 s on each side (less when that would pass 60 s), a chosen part of the same video, or a part of another file (Upload), which is shown without the crop. Until a file opens, the answer stays what it was; after a reload its name stays and the frame asks for it again. Moving the start or end chooses a part by itself. A wrong range is explained in the frame and blocks saving, and the typed value stays.

**Filters.** The On/Off switch in the clip card, and the badge on the question clip, change the preview only and turn amber while off. Exports and quiz clips always use the chosen filter. The Export tab says which one.

**Words.** Clip Studio says clip. Quiz Arena, pack files and server messages say episode.

**Quiz panel.** A question has exactly four answers, because the game does. The correct one is the question's fact, filled in mint, and editing it in either place changes both. Selecting another answer swaps the two, and the fact then has to be verified again. Wrong options have a source badge (designer, or suggested plus its rules), a Lock checkbox and a button that clears them. Players see the answers shuffled, so there is no order to set. Save stays disabled while the list under the bar names what is missing, in plain words. Discard changes and loading a saved clip can be undone. Render progress uses the editor's shared operation bar.

**Masks.** While drawing, the picture gets an amber dashed outline and a crosshair, and Esc cancels. Saved masks show as amber boxes numbered in drawing order. They dim outside their time range. Masks are optional and only hide what gives an answer away.

**New question.** A question always belongs to a fact, which holds its answer. New question offers every fact without one and adds the fact to the table if needed. The list in the bottom bar jumps to a question.

**Wrong options.** Suggested options show their rules as readable labels joined by a middle dot (for example "suggested: Same position · Same era"). Hovering shows each rule's description. A question's note line explains a failed lookup in plain words. While a lookup runs, the suggest buttons read "Looking up…" and are disabled. The difficulty hint appears only when it differs from the chosen difficulty. Giveaway warnings are muted text under the amber problems list, because they inform rather than block.

**AI helper.** It follows the ui-ai skill's states. **Idle** shows one button. **Running** shows an indeterminate spinner (static under reduced motion) with a plain estimate and a Cancel button. **Cancelled** says nothing changed. **Failed** shows the service's message, with Try again only when a retry can help; missing sign-in is permanent until the designer acts. **Done** shows a review list with the model and time: each suggestion with its confidence and evidence, and a Use button. Answer suggestions made before a fact or the wording changed are marked outdated in amber, not removed. No model reasoning or credentials are shown. Status lines use role=status and errors role=alert, so screen readers hear each change once.

**Engine.** A muted line under Import says where video is processed: in this browser, or in the local service and why. Browser renders use the same shared operation bar and phases as service renders.

**States.** No source, no active episode, a draft, ready to save, saving with progress, saved (with links to both clips and Quiz Arena), and a save error (the server's message). Drafts belong to their clip: they stay with it while it is trimmed or split, and survive reloads. The clip list, crop, filter and resolution are kept per video in the browser and come back, undoably, when the same video is opened again.
