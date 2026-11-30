const SELECTORS = [
  ".homeShell",
  ".homeStage",
  ".fullViewStage",
  ".fullViewBody"
];

function measure(element) {
  const width = Math.round(element.clientWidth);
  const height = Math.round(element.clientHeight);

  let mode = "wide";
  if (width < 560) mode = "compact";
  else if (width < 900) mode = "narrow";
  else if (width < 1200) mode = "medium";

  element.dataset.smartLayout = mode;
  element.style.setProperty("--smart-layout-width", `${width}px`);
  element.style.setProperty("--smart-layout-height", `${height}px`);
}

export function observeAppLayout(root = document.getElementById("root")) {
  if (!root) return () => {};

  const observed = new Set();
  const resizeObserver = new ResizeObserver(entries => {
    for (const entry of entries) measure(entry.target);
  });

  const scan = () => {
    for (const selector of SELECTORS) {
      root.querySelectorAll(selector).forEach(element => {
        if (element.closest(".posView") || observed.has(element)) return;
        observed.add(element);
        resizeObserver.observe(element);
        measure(element);
      });
    }
  };

  scan();

  const mutationObserver = new MutationObserver(scan);
  mutationObserver.observe(root, { childList: true, subtree: true });

  return () => {
    mutationObserver.disconnect();
    resizeObserver.disconnect();
    observed.clear();
  };
}
