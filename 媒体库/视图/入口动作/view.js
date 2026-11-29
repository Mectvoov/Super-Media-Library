// Share the existing QuickAdd chooser and type manager across library pages.
const vaultName = app.vault.getName();
const entryActions = window.__mediaLibraryEntryActions || (window.__mediaLibraryEntryActions = new Map());
if (entryActions.has(vaultName)) return;

const setAppIcon = (element, name, fallback) => {
  element.empty();
  try {
    const iconSetter = typeof setIcon === "function"
      ? setIcon
      : (window.__mediaLibraryObsidian?.setIcon || (typeof require === "function" ? require("obsidian").setIcon : null));
    if (iconSetter) {
      iconSetter(element, name);
      return;
    }
  } catch (error) {
  }
  element.setText(fallback);
};

const obsidianModalClass = () => {
  try {
    return window.__mediaLibraryObsidian?.Modal || (typeof require === "function" ? require("obsidian").Modal : null);
  } catch (error) {
    return null;
  }
};

const showProgressNotice = message => {
  try {
    const NoticeClass = window.__mediaLibraryObsidian?.Notice || (typeof require === "function" ? require("obsidian").Notice : null);
    if (NoticeClass) new NoticeClass(message);
  } catch (error) {
    console.error(message, error);
  }
};

const openTypeManager = () => {
  const typeController = window.__mediaLibraryTypeControllers?.get(vaultName);
  const ModalClass = obsidianModalClass();
  if (!ModalClass || !typeController) {
    showProgressNotice("作品类型管理暂时无法打开");
    return;
  }
  class TypeManagerModal extends ModalClass {
    onOpen() {
      this.modalEl.addClass("media-type-manager-modal");
      this.titleEl.setText("管理作品类型");
      const shell = this.contentEl.createDiv({ cls: "media-type-manager" });
      shell.createDiv({
        cls: "media-type-modal-intro",
        text: "只显示你需要的类型。停用只会隐藏新增入口和首页分类，不会修改已有作品。"
      });
      const selected = new Set(typeController.config.enabled);
      const list = shell.createDiv({ cls: "media-type-manager-list" });
      for (const type of typeController.getTypes()) {
        const row = list.createEl("label", { cls: `media-type-manager-row is-${type.id}` });
        const icon = row.createSpan({ cls: "media-type-manager-icon" });
        setAppIcon(icon, type.icon, "●");
        const copy = row.createSpan({ cls: "media-type-manager-copy" });
        copy.createEl("strong", { text: type.label });
        copy.createSpan({ text: type.subtitle });
        const checkbox = row.createEl("input", { attr: { type: "checkbox" } });
        checkbox.checked = selected.has(type.id);
        checkbox.addEventListener("change", () => {
          if (checkbox.checked) selected.add(type.id);
          else selected.delete(type.id);
        });
      }
      const footer = shell.createDiv({ cls: "media-type-modal-footer" });
      footer.createEl("button", { text: "取消", attr: { type: "button" } })
        .addEventListener("click", () => this.close());
      const save = footer.createEl("button", { cls: "mod-cta", text: "保存", attr: { type: "button" } });
      save.addEventListener("click", async () => {
        if (!selected.size) {
          showProgressNotice("至少保留一种已启用的作品类型");
          return;
        }
        save.disabled = true;
        save.setText("正在保存…");
        try {
          await typeController.saveEnabled([...selected]);
          this.close();
          showProgressNotice("作品类型已更新");
          window.setTimeout(() => {
            app.commands.executeCommandById("dataview:force-refresh-views");
            try {
              const MarkdownViewClass = typeof require === "function" ? require("obsidian").MarkdownView : null;
              const activeView = MarkdownViewClass ? app.workspace.getActiveViewOfType(MarkdownViewClass) : null;
              activeView?.previewMode?.rerender?.(true);
            } catch (error) {
              console.warn("无法立即刷新媒体库首页。", error);
            }
          }, 80);
        } catch (error) {
          save.disabled = false;
          save.setText("保存");
          showProgressNotice(error.message || "作品类型保存失败");
        }
      });
    }
    onClose() {
      this.contentEl.empty();
    }
  }
  new TypeManagerModal(app).open();
};

const watchCollectionForm = () => {
  let observer;
  let timeout;
  const stop = () => {
    observer?.disconnect();
    if (timeout) window.clearTimeout(timeout);
  };
  const localize = () => {
    for (const form of document.querySelectorAll(".quickAddModal.onePageInputModal")) {
      const fields = [...form.querySelectorAll(".setting-item-name")];
      if (!fields.some(field => field.textContent.trim() === "合集名称")) continue;
      const title = form.querySelector(".qa-onepage-title");
      const buttons = [...form.querySelectorAll("button")];
      if (!title || !buttons.some(button => button.textContent.trim() === "Submit")) continue;
      if (title && title.textContent.trim() === "Provide inputs") title.textContent = "新建合集或系列";
      for (const field of fields) {
        if (field.textContent.trim() === "series,collection") field.textContent = "合集类型";
      }
      for (const button of buttons) {
        const label = button.textContent.trim();
        if (label === "Submit") button.textContent = "创建";
        else if (label === "Cancel") button.textContent = "取消";
      }
      const close = form.querySelector(".modal-close-button");
      if (close) close.setAttribute("aria-label", "关闭");
      stop();
      return;
    }
  };
  observer = new MutationObserver(localize);
  observer.observe(document.body, { childList: true, subtree: true });
  timeout = window.setTimeout(stop, 10000);
  localize();
  return stop;
};

const openCollectionCreator = modal => {
  const quickAdd = app.plugins?.plugins?.quickadd;
  const choice = quickAdd?.getChoiceById?.("5c24e729-3af9-4686-b593-64b1f824ab7e");
  const executeChoice = quickAdd?.api?.executeChoice;
  if (!choice || typeof executeChoice !== "function") {
    showProgressNotice("无法打开合集与系列创建表单，请检查 QuickAdd 配置");
    return false;
  }
  modal.close();
  window.setTimeout(() => {
    const stopWatching = watchCollectionForm();
    Promise.resolve().then(() => executeChoice.call(quickAdd.api, choice.name))
      .catch(error => {
        if (error?.name === "MacroAbortError") return;
        console.error("无法创建合集或系列", error);
        showProgressNotice("无法创建合集或系列，请检查 QuickAdd 配置");
      }).finally(stopWatching);
  }, 80);
  return true;
};

const openTypePicker = () => {
  const typeController = window.__mediaLibraryTypeControllers?.get(vaultName);
  const ModalClass = obsidianModalClass();
  if (!ModalClass || !typeController) {
    app.commands.executeCommandById("quickadd:choice:a8f3f962-2f97-4b42-86fb-8c8e3571d9e0");
    return;
  }
  class TypePickerModal extends ModalClass {
    onOpen() {
      this.modalEl.addClass("media-type-picker-modal");
      this.showTypes();
    }
    showTypes() {
      this.contentEl.empty();
      this.titleEl.setText("新增作品");
      const shell = this.contentEl.createDiv({ cls: "media-type-picker" });
      const toolbar = shell.createDiv({ cls: "media-type-picker-toolbar" });
      toolbar.createDiv({ cls: "media-type-modal-intro", text: "选择作品类型，再继续豆瓣导入或手动新增。" });
      const manage = toolbar.createEl("button", { cls: "media-type-manage-button", attr: { type: "button" } });
      const manageIcon = manage.createSpan({ cls: "media-type-manage-icon" });
      setAppIcon(manageIcon, "settings-2", "⚙");
      manage.createSpan({ text: "管理作品类型" });
      manage.addEventListener("click", () => {
        this.close();
        window.setTimeout(openTypeManager, 0);
      });
      shell.createEl("h3", { cls: "media-type-picker-section-title", text: "作品类型" });
      const grid = shell.createDiv({ cls: "media-type-picker-grid" });
      for (const type of typeController.getTypes({ includeDisabled: false })) {
        const button = grid.createEl("button", {
          cls: `media-type-picker-card is-${type.id}`,
          attr: { type: "button", "aria-label": `新增${type.label}` }
        });
        const cardHeader = button.createSpan({ cls: "media-type-picker-head" });
        const icon = cardHeader.createSpan({ cls: "media-type-picker-icon" });
        setAppIcon(icon, type.icon, "●");
        cardHeader.createEl("strong", { text: type.label });
        button.addEventListener("click", () => {
          if (app.isMobile || document.body.classList.contains("is-mobile")) {
            void typeController.launch(type.id, { modal: this, onBack: () => this.showTypes() })
              .catch(error => {
                console.error(`无法打开新增${type.label}菜单`, error);
                showProgressNotice(`无法打开新增${type.label}菜单，请检查 QuickAdd 配置`);
              });
            return;
          }
          this.close();
          window.setTimeout(() => typeController.launch(type.id), 0);
        });
      }
      const collectionSection = shell.createDiv({ cls: "media-type-collection-section" });
      collectionSection.createEl("h3", { text: "合集与系列" });
      const createCollection = collectionSection.createEl("button", {
        cls: "media-type-collection-create",
        attr: { type: "button", "aria-label": "合集或系列" }
      });
      const collectionIcon = createCollection.createSpan({ cls: "media-type-collection-icon" });
      setAppIcon(collectionIcon, "library-big", "▦");
      const collectionCopy = createCollection.createSpan({ cls: "media-type-collection-copy" });
      collectionCopy.createEl("strong", { text: "合集或系列" });
      createCollection.addEventListener("click", () => openCollectionCreator(this));
    }
    onClose() {
      this.contentEl.empty();
    }
  }
  new TypePickerModal(app).open();
};

entryActions.set(vaultName, { openTypeManager, openTypePicker });
