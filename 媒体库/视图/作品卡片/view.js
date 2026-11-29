// Reuse cover loading and the coverless/error state; each view still owns its layout.
window.__mediaLibraryCardArtwork ||= Object.freeze({
  mount(host, { url, alt = "", label = "作品", fallbackClass }) {
    const fallback = () => host.createSpan({ text: label, ...(fallbackClass ? { cls: fallbackClass } : {}) });
    if (!url) {
      fallback();
      return;
    }
    const image = host.createEl("img", { attr: { alt, loading: "lazy" } });
    image.addEventListener("error", () => {
      image.remove();
      fallback();
    }, { once: true });
    image.setAttribute("src", url);
  }
});
