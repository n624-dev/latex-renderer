export function positionMenu(menu: HTMLDetailsElement) {
  const box = menu.lastElementChild;
  if (!box || !menu.open) return;
  menu.classList.remove("start", "up");
  if (box.getBoundingClientRect().left < 0) menu.classList.add("start");
  const rect = box.getBoundingClientRect();
  if (rect.bottom > innerHeight && rect.top > innerHeight / 2)
    menu.classList.add("up");
  for (const group of box.querySelectorAll(".seg")) {
    group.classList.remove("stacked");
    if (
      [...group.children].some(
        (button) => button.scrollWidth > button.clientWidth,
      )
    )
      group.classList.add("stacked");
  }
  mark(box);
}
function mark(box: Element) {
  box.classList.toggle(
    "more-below",
    box.scrollHeight - box.clientHeight - box.scrollTop > 4,
  );
}

export function installMenus() {
  const open = () =>
    document.querySelectorAll<HTMLDetailsElement>("details.menu[open]");
  const update = () => open().forEach(positionMenu);
  const closeOthers = (event: Event) => {
    for (const menu of open())
      if (event.target instanceof Node && !menu.contains(event.target))
        menu.open = false;
  };
  document.addEventListener("click", closeOthers);
  document.addEventListener("focusin", closeOthers);
  document.addEventListener("focusout", (event) => {
    const menu =
      event.target instanceof Element
        ? event.target.closest<HTMLDetailsElement>("details.menu[open]")
        : null;
    if (
      menu &&
      event.relatedTarget instanceof Node &&
      !menu.contains(event.relatedTarget)
    )
      menu.open = false;
  });
  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    const menu = [...open()].at(-1);
    if (!menu) return;
    event.preventDefault();
    menu.open = false;
    menu.querySelector("summary")?.focus();
  });
  document.addEventListener(
    "toggle",
    (event) => {
      if (event.target instanceof HTMLDetailsElement) {
        const menu = event.target.closest<HTMLDetailsElement>("details.menu");
        if (menu) positionMenu(menu);
      }
    },
    true,
  );
  document.addEventListener(
    "scroll",
    (event) => {
      if (
        event.target instanceof Element &&
        event.target.matches(".menu > div")
      )
        mark(event.target);
    },
    true,
  );
  window.addEventListener("resize", update);
  void document.fonts.ready.then(update);
}
