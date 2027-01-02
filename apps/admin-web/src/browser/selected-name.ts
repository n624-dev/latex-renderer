// Native selects cannot wrap. Show the full choice only when it is clipped.
export function showSelectedName(
  select: HTMLSelectElement,
  fullName: HTMLElement,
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
    fullName.textContent = name;
    fullName.hidden =
      !select.value || (context?.measureText(name).width ?? Infinity) <= width;
  };
  select.addEventListener("change", showLongName);
  const observer = new ResizeObserver(showLongName);
  observer.observe(select);
  showLongName();
  return observer;
}
