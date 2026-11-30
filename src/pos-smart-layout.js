export function observePOSLayout(root) {
  const workspace = root.querySelector(".posWorkspace");
  if (!workspace) return () => {};

  let animationFrame = 0;

  const update = () => {
    cancelAnimationFrame(animationFrame);

    animationFrame = requestAnimationFrame(() => {
      const width = Math.round(workspace.getBoundingClientRect().width);
      const height = Math.round(workspace.getBoundingClientRect().height);

      const mode = width < 760
        ? "compact"
        : width < 1100
          ? "standard"
          : "wide";

      root.dataset.posLayoutMode = mode;
      root.style.setProperty("--pos-available-width", `${width}px`);
      root.style.setProperty("--pos-available-height", `${height}px`);
    });
  };

  const observer = new ResizeObserver(update);
  observer.observe(root);
  observer.observe(workspace);
  window.addEventListener("resize", update, { passive: true });

  update();

  return () => {
    observer.disconnect();
    window.removeEventListener("resize", update);
    cancelAnimationFrame(animationFrame);
    delete root.dataset.posLayoutMode;
    root.style.removeProperty("--pos-available-width");
    root.style.removeProperty("--pos-available-height");
  };
}