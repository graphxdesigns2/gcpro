"use strict";

/**
 * The demo control panel.
 *
 * It mirrors the browser popup’s own header, hero, switch list and footer so
 * the demo shows the extension as it really looks. Feature state lives in
 * demo/mock.js.
 */
(() => {
  const lang = (document.documentElement.lang || "en")
    .toLowerCase()
    .startsWith("fr")
    ? "fr"
    : "en";

  const TEXT = {
    en: {
      panelLabel: "GCPro demo controls",
      by: "by Angelo Destro",
      eyebrow: "Bilingual view",
      compareTitle: "Compare EN / FR",
      compareCopy:
        "Open the page you’re on and its other language version side by side.",
      compare: "Compare pages",
      group: "Enhancements",
      bug: "Bug reporting:",
      active: (count) => `${count} active`,
      features: [
        {
          key: "dateAtTop",
          name: "Date modified at top",
          hint: "Moves the date line above the title.",
          icon: "i-top",
        },
        {
          key: "redFootnotes",
          name: "Red footnotes",
          hint: "Red badges for footnote links.",
          icon: "i-note",
        },
        {
          key: "anchorLinks",
          name: "Copy anchor links",
          hint: "Copy buttons beside headings.",
          icon: "i-link",
        },
        {
          key: "darkMode",
          name: "Dark theme",
          hint: "Restyles the page and its components.",
          icon: "i-moon",
        },
        {
          key: "backToTop",
          name: "Back to top",
          hint: "Floating button after you scroll.",
          icon: "i-up",
        },
        {
          key: "environmentSwitcher",
          name: "Environment switcher",
          hint: "Movable Live / Preview bar.",
          icon: "i-env",
        },
        {
          key: "linkChecker",
          name: "Broken link checker",
          hint: "A simulated 404, 403 and missing anchor.",
          icon: "i-broken",
        },
        {
          key: "pageHealth",
          name: "Page health",
          hint: "Score card and review checklist.",
          icon: "i-health",
        },
      ],
    },
    fr: {
      panelLabel: "Commandes de la démo GCPro",
      by: "par Angelo Destro",
      eyebrow: "Vue bilingue",
      compareTitle: "Comparer EN / FR",
      compareCopy:
        "Ouvrez la page sur laquelle vous êtes et sa version dans l’autre langue côte à côte.",
      compare: "Comparer les pages",
      group: "Améliorations",
      bug: "Signaler un bogue :",
      active: (count) => `${count} ${count > 1 ? "actifs" : "actif"}`,
      features: [
        {
          key: "dateAtTop",
          name: "Date de modification en haut",
          hint: "Déplace la date au-dessus du titre.",
          icon: "i-top",
        },
        {
          key: "redFootnotes",
          name: "Notes de bas de page en rouge",
          hint: "Pastilles rouges pour les notes.",
          icon: "i-note",
        },
        {
          key: "anchorLinks",
          name: "Copier les liens d’ancrage",
          hint: "Boutons de copie près des titres.",
          icon: "i-link",
        },
        {
          key: "darkMode",
          name: "Thème sombre",
          hint: "Remet en couleur la page et ses composants.",
          icon: "i-moon",
        },
        {
          key: "backToTop",
          name: "Retour en haut",
          hint: "Bouton flottant après défilement.",
          icon: "i-up",
        },
        {
          key: "environmentSwitcher",
          name: "Sélecteur d’environnement",
          hint: "Barre mobile Live / Preview.",
          icon: "i-env",
        },
        {
          key: "linkChecker",
          name: "Vérificateur de liens brisés",
          hint: "404, 403 et ancre manquante simulés.",
          icon: "i-broken",
        },
        {
          key: "pageHealth",
          name: "Santé de la page",
          hint: "Pointage et liste de vérification.",
          icon: "i-health",
        },
      ],
    },
  }[lang];

  /* Walkthrough copy and the element each step brings into view. */
  const TOUR = {
    en: {
      panelLabel: "Enhancement walkthrough",
      start: "Walk through enhancements",
      step: (index, total) => `Step ${index} of ${total}`,
      back: "Back",
      next: "Next",
      done: "Done",
      exit: "Exit walkthrough",
      features: {
        dateAtTop: {
          copy: "Moves “Date modified” above the page title, where page metadata belongs.",
          focus: ".gcpro-datemod",
          block: "center",
          target: ".gcpro-datemod",
        },
        redFootnotes: {
          copy: "Turns footnote markers into red chips so references are easy to spot.",
          focus: "#fn1-rf",
          block: "center",
          target: "main .fn-lnk",
        },
        anchorLinks: {
          copy: "Adds a copy button beside each heading for sharing a direct link.",
          focus: "main h2",
          block: "center",
          target: "main h2",
        },
        darkMode: {
          copy: "Switches the page, its components and this panel to a dark palette.",
          focus: "#wb-bnr",
          target: "main",
        },
        backToTop: {
          copy: "Adds a floating button that brings you back after scrolling down.",
          focus: "#apply",
          target: ".gcpro-top",
        },
        environmentSwitcher: {
          copy: "Shows a draggable Live / Preview bar so environments are unmistakable.",
          target: ".gcpro-env",
        },
        linkChecker: {
          copy: "Checks the article’s links and lists broken or unverified ones.",
          target: ".gcpro-linkcheck",
        },
        pageHealth: {
          copy: "Scores the page and lists what still needs a review.",
          target: ".gcpro-health",
        },
      },
    },
    fr: {
      panelLabel: "Visite guidée des améliorations",
      start: "Visite guidée des améliorations",
      step: (index, total) => `Étape ${index} sur ${total}`,
      back: "Précédent",
      next: "Suivant",
      done: "Terminé",
      exit: "Quitter la visite",
      features: {
        dateAtTop: {
          copy: "Place la date de modification au-dessus du titre, comme métadonnée de la page.",
          focus: ".gcpro-datemod",
          block: "center",
          target: ".gcpro-datemod",
        },
        redFootnotes: {
          copy: "Transforme les notes de bas de page en pastilles rouges bien visibles.",
          focus: "#fn1-rf",
          block: "center",
          target: "main .fn-lnk",
        },
        anchorLinks: {
          copy: "Ajoute un bouton de copie près de chaque titre pour partager un lien direct.",
          focus: "main h2",
          block: "center",
          target: "main h2",
        },
        darkMode: {
          copy: "Passe la page, ses composants et ce panneau à une palette sombre.",
          focus: "#wb-bnr",
          target: "main",
        },
        backToTop: {
          copy: "Ajoute un bouton flottant pour revenir en haut après avoir défilé.",
          focus: "#demande",
          target: ".gcpro-top",
        },
        environmentSwitcher: {
          copy: "Affiche une barre mobile En ligne / Aperçu pour distinguer les environnements.",
          target: ".gcpro-env",
        },
        linkChecker: {
          copy: "Vérifie les liens de l’article et liste les liens brisés ou non vérifiés.",
          target: ".gcpro-linkcheck",
        },
        pageHealth: {
          copy: "Évalue la page et liste ce qui reste à réviser.",
          target: ".gcpro-health",
        },
      },
    },
  }[lang];

  const NS = "http://www.w3.org/2000/svg";

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
  }

  function icon(id) {
    const svg = document.createElementNS(NS, "svg");
    svg.setAttribute("class", "icon");
    svg.setAttribute("aria-hidden", "true");
    const use = document.createElementNS(NS, "use");
    use.setAttribute("href", `#${id}`);
    svg.append(use);
    return svg;
  }

  function image(className, src) {
    const img = document.createElement("img");
    img.className = className;
    img.src = src;
    img.alt = "";
    img.setAttribute("aria-hidden", "true");
    return img;
  }

  const panel = el("aside", "demo-panel");
  panel.setAttribute("aria-label", TEXT.panelLabel);

  /* Header: the same mark, name, version and author line as the popup. */
  const head = el("div", "demo-head");
  const version = el("span", "demo-ver", "v0.4.3");
  const titleRow = el("div", "demo-title-row");
  titleRow.append(el("h2", "demo-title-text", "GCPro"), version);

  const title = el("div", "demo-title");
  title.append(titleRow, el("p", "demo-sub", TEXT.by));

  head.append(image("demo-mark", "../icons/icon.svg"), title);

  const body = el("div", "demo-body");
  body.id = "demoBody";

  /* Hero: the popup’s Compare EN / FR card, wired to the demo Compare. */
  const hero = el("section", "demo-hero");
  const compareButton = el("button", "demo-compare");
  compareButton.type = "button";
  compareButton.append(
    icon("i-compare"),
    el("span", null, TEXT.compare),
    el("span", "demo-chev", "›")
  );
  hero.append(
    image("demo-hero-leaf", "../icons/icon.svg"),
    el("p", "demo-eyebrow", TEXT.eyebrow),
    el("h3", "demo-hero-title", TEXT.compareTitle),
    el("p", "demo-hero-copy", TEXT.compareCopy),
    compareButton
  );

  /* Walkthrough: one enhancement at a time, in the same order as the list. */
  const tourStart = el("button", "demo-tour-start", TOUR.start);
  tourStart.type = "button";

  const tour = el("section", "demo-tour");
  tour.hidden = true;
  tour.setAttribute("aria-label", TOUR.panelLabel);
  tour.setAttribute("aria-live", "polite");

  const tourTop = el("div", "demo-tour-top");
  const tourStepLabel = el("span", "demo-tour-step");
  const tourExit = el("button", "demo-tour-exit", "×");
  tourExit.type = "button";
  tourExit.setAttribute("aria-label", TOUR.exit);
  tourTop.append(tourStepLabel, tourExit);

  const tourHeading = el("div", "demo-tour-heading");
  const tourIcon = el("span", "demo-tour-icon");
  const tourTitle = el("h3", "demo-tour-title");
  tourHeading.append(tourIcon, tourTitle);
  const tourCopy = el("p", "demo-tour-copy");

  const tourDots = el("div", "demo-tour-dots");
  tourDots.setAttribute("aria-hidden", "true");
  for (const feature of TEXT.features) tourDots.append(el("span", "demo-tour-dot"));

  const tourActions = el("div", "demo-tour-actions");
  const tourBack = el("button", "demo-tour-back", TOUR.back);
  tourBack.type = "button";
  const tourNext = el("button", "demo-tour-next", TOUR.next);
  tourNext.type = "button";
  tourActions.append(tourBack, tourNext);

  tour.append(tourTop, tourHeading, tourCopy, tourDots, tourActions);

  /* Page spotlight: dims everything except the element the step changes. */
  const spotlight = el("div", "demo-spotlight");
  spotlight.hidden = true;
  spotlight.setAttribute("aria-hidden", "true");

  /* Label row with the live active count. */
  const labelRow = el("div", "demo-label-row");
  const count = el("span", "demo-count");
  count.setAttribute("aria-live", "polite");
  const countDot = el("span", "demo-count-dot");
  countDot.setAttribute("aria-hidden", "true");
  const countText = el("span", "demo-count-text");
  count.append(countDot, countText);
  labelRow.append(el("h3", "demo-label", TEXT.group), count);

  const list = el("div", "demo-list");
  list.setAttribute("role", "group");
  list.setAttribute("aria-label", TEXT.group);

  const inputs = [];
  for (const feature of TEXT.features) {
    const row = document.createElement("label");
    row.className = "demo-row";
    row.htmlFor = feature.key;
    row.title = feature.hint;

    const name = el("span", "demo-name", feature.name);

    const input = document.createElement("input");
    input.type = "checkbox";
    input.className = "demo-switch";
    input.id = feature.key;
    input.dataset.key = feature.key;
    input.setAttribute("aria-label", feature.name);
    input.checked = Boolean(window.GCProDemo.settings[feature.key]);
    input.addEventListener("change", () => {
      window.GCProDemo.set(feature.key, input.checked);
      refreshCount();
      // Flipping a switch by hand leaves the guided order.
      if (tourStep >= 0) endTour(false);
    });
    inputs.push(input);

    const ic = el("span", "demo-ic");
    ic.append(icon(feature.icon));
    row.append(ic, name, input);
    list.append(row);
  }

  const foot = el("footer", "demo-foot");
  const mail = el("a", null, "angelo.destro@hc-sc.gc.ca");
  mail.href = "mailto:angelo.destro@hc-sc.gc.ca";
  foot.append(el("span", null, `${TEXT.bug} `), mail);

  body.append(hero, tourStart, labelRow, list, foot);
  panel.append(head, body);
  document.body.append(panel, spotlight, tour);

  function refreshCount() {
    const active = inputs.filter((input) => input.checked).length;
    countText.textContent = TEXT.active(active);
  }

  refreshCount();

  /* ------------------------------------------------------------------ tour */

  let tourStep = -1;
  let spotlightTimer = 0;
  let focusPending = false;

  const isMobileLayout = () => window.matchMedia("(max-width: 900px)").matches;

  function tourTarget() {
    if (tourStep < 0) return null;
    const selector = TOUR.features[TEXT.features[tourStep].key]?.target;
    const target = selector ? document.querySelector(selector) : null;
    if (!target) return null;

    const style = getComputedStyle(target);
    if (
      style.display === "none" ||
      style.visibility === "hidden" ||
      Number(style.opacity) === 0
    ) {
      return null;
    }
    return target;
  }

  /* The card lives on the page, so keep it in the free space: left of the panel
     on desktop, above the bottom sheet on narrow screens. */
  function positionTourCard() {
    if (tourStep < 0) return;

    const mobile = isMobileLayout();
    const margin = mobile ? 8 : 12;
    const gap = 12;
    const panelRect = panel.getBoundingClientRect();
    const targetRect = tourTarget()?.getBoundingClientRect() || null;

    let width;
    if (mobile) {
      width = window.innerWidth - margin * 2;
      tour.style.width = `calc(100vw - ${margin * 2}px)`;
    } else {
      const freeRight = panelRect.left - gap;
      width = Math.min(320, Math.max(240, freeRight - margin));
      tour.style.width = `${width}px`;
    }

    const height = tour.offsetHeight;
    let left = margin;
    let top;

    if (mobile) {
      // Above the sheet, leaving the site header uncovered.
      top = Math.max(margin, panelRect.top - margin - height);
    } else {
      const freeRight = panelRect.left - gap;
      if (targetRect) {
        // Prefer the open space below the target, then above it. A target that
        // fills the view (the whole page for the theme step) has no free side,
        // so park the card at the bottom instead of over the site header.
        const below = targetRect.bottom + gap + 8;
        const above = targetRect.top - gap - 8 - height;
        const fitsBelow = below + height <= window.innerHeight - margin;
        const fitsAbove = above >= margin;
        const largeTarget = targetRect.height > window.innerHeight * 0.45;
        top = fitsBelow
          ? below
          : fitsAbove && !largeTarget
            ? above
            : window.innerHeight - margin - height;
        left = Math.min(Math.max(margin, targetRect.left), freeRight - width);
      } else {
        top = window.innerHeight - margin - height;
      }
    }

    left = Math.max(margin, Math.min(left, window.innerWidth - margin - width));
    top = Math.max(margin, Math.min(top, window.innerHeight - margin - height));

    tour.style.left = `${left}px`;
    tour.style.right = "auto";
    tour.style.top = `${top}px`;
  }

  /* Jump the current step into view. Moving instantly keeps the card and the
     ring together in the same frame. */
  function focusTour() {
    const copy = TOUR.features[TEXT.features[tourStep].key] || {};
    if (!copy.focus) return true;

    // Features apply on a storage listener, so a widget can appear a tick after
    // its switch flips. Report false and let positionTour retry.
    const target = document.querySelector(copy.focus);
    if (!target) return false;

    if (isMobileLayout()) {
      // Centre the target between the card and the bottom sheet.
      const cardTop = parseFloat(tour.style.top) || 0;
      const rect = target.getBoundingClientRect();
      const center = rect.top + rect.height / 2;
      const wanted = cardTop > 24 ? cardTop / 2 : window.innerHeight / 2;
      window.scrollBy({ top: center - wanted, behavior: "auto" });
      return true;
    }

    target.scrollIntoView({ behavior: "auto", block: copy.block || "start" });
    return true;
  }

  function positionTour() {
    if (tourStep < 0) return;
    if (focusPending && focusTour()) {
      focusPending = false;
      positionTourCard();
    }
    positionTourCard();
    positionSpotlight();
  }

  function positionSpotlight() {
    if (tourStep < 0) {
      spotlight.hidden = true;
      return;
    }

    const target = tourTarget();
    if (!target) {
      spotlight.hidden = true;
      return;
    }

    const pad = 7;
    const rect = target.getBoundingClientRect();
    const top = Math.max(4, rect.top - pad);
    const left = Math.max(4, rect.left - pad);
    const right = Math.min(window.innerWidth - 4, rect.right + pad);
    const bottom = Math.min(window.innerHeight - 4, rect.bottom + pad);

    if (right - left < 4 || bottom - top < 4) {
      spotlight.hidden = true;
      return;
    }

    spotlight.hidden = false;
    spotlight.style.top = `${top}px`;
    spotlight.style.left = `${left}px`;
    spotlight.style.width = `${right - left}px`;
    spotlight.style.height = `${bottom - top}px`;
  }

  function setTourStep(next) {
    const total = TEXT.features.length;
    const feature = TEXT.features[next];
    const copy = TOUR.features[feature.key] || {};
    tourStep = next;

    // Show exactly one enhancement at a time.
    for (const input of inputs) {
      const wanted = input.dataset.key === feature.key;
      if (input.checked === wanted) continue;
      input.checked = wanted;
      window.GCProDemo.set(input.dataset.key, wanted);
    }
    refreshCount();

    for (const row of list.children) {
      row.classList.toggle("is-touring", row.htmlFor === feature.key);
    }

    tourStepLabel.textContent = TOUR.step(next + 1, total);
    tourTitle.textContent = feature.name;
    tourCopy.textContent = copy.copy || feature.hint;
    tourIcon.replaceChildren(icon(feature.icon));
    [...tourDots.children].forEach((dot, index) => {
      dot.classList.toggle("is-on", index <= next);
      dot.classList.toggle("is-current", index === next);
    });
    tourBack.disabled = next === 0;
    tourNext.textContent = next === total - 1 ? TOUR.done : TOUR.next;

    // Lay the card out first so a narrow screen can reserve the room above the
    // sheet, then bring the target into view and settle both layers.
    positionTourCard();
    focusPending = !focusTour();
    positionTourCard();
    positionSpotlight();
    requestAnimationFrame(positionTour);
  }

  function startTour() {
    window.GCProDemo.reset();
    refreshCount();
    tourStart.hidden = true;
    tour.hidden = false;
    setTourStep(0);
    if (!spotlightTimer) {
      // Fixed widgets appear after scrolling or checking; keep the ring and the
      // card on them.
      spotlightTimer = window.setInterval(positionTour, 250);
    }
  }

  function endTour(reset = true) {
    if (reset) window.GCProDemo.reset();
    refreshCount();
    for (const row of list.children) row.classList.remove("is-touring");
    tourStep = -1;
    focusPending = false;
    tour.hidden = true;
    tourStart.hidden = false;
    spotlight.hidden = true;
    if (spotlightTimer) {
      clearInterval(spotlightTimer);
      spotlightTimer = 0;
    }
    if (reset) tourStart.focus();
  }

  window.addEventListener("scroll", positionTour, { passive: true });
  window.addEventListener("resize", positionTour);

  tourStart.addEventListener("click", startTour);
  tourExit.addEventListener("click", () => endTour());
  tourBack.addEventListener("click", () => {
    if (tourStep > 0) setTourStep(tourStep - 1);
  });
  tourNext.addEventListener("click", () => {
    if (tourStep < 0) return;
    if (tourStep === TEXT.features.length - 1) endTour();
    else setTourStep(tourStep + 1);
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && tourStep >= 0) endTour();
  });

  /* Keep the version in step with the manifest the demo ships with. */
  fetch("../manifest.json")
    .then((response) => (response.ok ? response.json() : null))
    .then((manifest) => {
      if (manifest?.version) version.textContent = `v${manifest.version}`;
    })
    .catch(() => {
      // The hard-coded version above is a fine fallback.
    });

  /* Another script (or the console) may change a setting directly. */
  window.addEventListener("gcpro:demo-change", (event) => {
    const { key, value } = event.detail || {};
    const input = panel.querySelector(`.demo-switch[data-key="${key}"]`);
    if (input) input.checked = Boolean(value);
    refreshCount();
  });

  compareButton.addEventListener("click", () => {
    window.GCProDemo.compare();
  });

  /* The header search is decoration; never let it reload the sample page. */
  document
    .querySelector(".fip-search")
    ?.addEventListener("submit", (event) => event.preventDefault());
})();
