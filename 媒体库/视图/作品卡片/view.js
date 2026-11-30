// Reuse cover loading and the coverless/error state; each view still owns its layout.
if (!window.__mediaLibraryCardArtwork || window.__mediaLibraryCardArtwork.version !== 2) {
  window.__mediaLibraryCardArtwork = Object.freeze({
    version: 2,
    mount(host, { url, alt = "", label = "作品", fallbackClass, priority = "auto", fillContainer = false } = {}) {
      const fallback = () => {
        if (fillContainer) return;
        host.createSpan({ text: label, ...(fallbackClass ? { cls: fallbackClass } : {}) });
      };
      if (!url) {
        fallback();
        return null;
      }
      if (fillContainer) {
        host.style.overflow = "hidden";
      }
      const attr = { alt, loading: "lazy", decoding: "async" };
      if (priority === "high" || priority === "low") {
        attr.fetchpriority = priority;
      }
      const image = host.createEl("img", { attr });
      if (fillContainer) {
        image.style.width = "100%";
        image.style.height = "100%";
        image.style.objectFit = "cover";
        image.style.objectPosition = "center";
        image.style.display = "block";
        image.style.borderRadius = "inherit";
      }
      image.addEventListener("error", () => {
        image.remove();
        fallback();
      }, { once: true });
      image.setAttribute("src", url);
      return image;
    }
  });
}
