// Native selects cannot wrap. Show the full choice only when it is clipped.
export function showSelectedName(
  select: HTMLSelectElement,
  fullName: HTMLElement,
) {
  return observeSelectedName(select, (name, clipped) => {
    fullName.textContent = name;
    fullName.hidden = !clipped;
  }).observer;
}

export function observeSelectedName(
  select: HTMLSelectElement,
  render: (name: string, clipped: boolean) => void,
) {
  const context = document.createElement("canvas").getContext("2d");
  const showLongName = () => {
    const style = getComputedStyle(select);
    const width =
      select.clientWidth -
      parseFloat(style.paddingInlineStart) -
      parseFloat(style.paddingInlineEnd);
    const name = select.selectedOptions[0]?.text ?? "";
    if (context) context.font = style.fontSize + " " + style.fontFamily;
    render(
      name,
      !!select.value && (context?.measureText(name).width ?? Infinity) > width,
    );
  };
  select.addEventListener("change", showLongName);
  const observer = new ResizeObserver(showLongName);
  observer.observe(select);
  showLongName();
  return { observer, refresh: showLongName };
}
