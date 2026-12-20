# Quiz Arena design contract

**Audience and task.** A football fan on a phone or laptop watches a short redacted clip, answers several multiple-choice questions about it, and then checks the reveal. The main loop is watching, answering, locking, then the reveal. Each step should take one tap and need no reading beyond the question.

**Identity.** Keep the dark pitch palette that Quiz Arena 0.1 introduced. Background `#101d18`, surfaces `#1c3026`, borders `#3b5948` and `#4d6b58`, body text `#edf4e9`, secondary text `#b1c7b7`, and lime accent `#d6f78e` on `#192c17` for primary actions and points. Right answers use `#8fe38a`, wrong ones `#ff9a8a`, and the update banner amber `#3a3417`. Use the system font. Headings are tight and bold, and points use large numbers.

**Layout.** Use one column, at most 720 px wide. From top to bottom: progress, the clip (16:9, black letterbox), hints with potential points, the question cards, and a full-width Lock button. Options sit in a 2×2 grid above 520 px and stack below it. Touch targets are at least 44 px. There is no horizontal scroll at 375 to 430 px portrait or at 844 × 390 landscape.

**Question cards.** Each question is a `fieldset` of radio inputs, so arrows and Space work. A card shows the difficulty badge, an Optional badge where it applies, and the live "Worth" value. Options removed by 50/50 stay visible, struck through and disabled. After locking, the right option is green with a Correct tag. A wrong pick is red with a Your answer tag. Each card then gets a result line.

**States.**
- Loading: "Loading packs…" with `aria-busy`.
- Empty: points to `quiz-packs/`.
- Error: the pack list or the pack could not be opened. Pack validation lists its first three problems.
- Offline: the cached shell says packs need the local service.
- Clip error: shown under the video.
- Lock before all required answers: names the missing question numbers and moves focus to the first one.

**Update banner.** It is non-blocking, uses `role="status"`, sticks to the bottom above the safe area and is hidden in print. It has **Reload** and **Dismiss** buttons. During a game, Reload first asks once to confirm ("Reloading ends the current game"). It never reloads by itself.

**Motion.** Only the points pop (220 ms) and the progress bar transition. Both turn off under `prefers-reduced-motion`. No state waits on an animation.
