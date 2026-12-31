import { extStates } from '../core/state.js';
import { SettingsService } from '../services/SettingsService.js';
import { ApiService } from '../services/ApiService.js';
import { MainUI } from './MainUI.js';
import { SettingsUI } from './SettingsUI.js';

const {
    callGenericPopup,
    POPUP_TYPE,
} = SillyTavern.getContext();

const WAND_CONTAINER_ID = 'extblocks_wand_container';
const WAND_BUTTON_ID = 'extblocks_wand_button';

export const QuickPanelUI = {
    popupRoot: null,
    settingsPanel: null,
    settingsPlaceholder: null,

    async init() {
        this.mountWandButton();
    },

    mountWandButton(retries = 20) {
        const menu = $('#extensionsMenu');

        if (!menu.length) {
            if (retries > 0) {
                setTimeout(() => this.mountWandButton(retries - 1), 250);
            } else {
                console.warn('[ExtBlocks] Could not mount quick panel button: extensions menu was not found.');
            }
            return;
        }

        let container = $(`#${WAND_CONTAINER_ID}`);
        if (!container.length) {
            container = $(`<div id="${WAND_CONTAINER_ID}" class="extension_container"></div>`);
            menu.append(container);
        }

        if (!$(`#${WAND_BUTTON_ID}`).length) {
            const button = $(`
                <div id="${WAND_BUTTON_ID}" class="list-group-item flex-container flexGap5" title="ExtBlocks">
                    <div class="fa-solid fa-cubes extensionsMenuExtensionButton"></div>
                    <span>ExtBlocks</span>
                </div>
            `);
            container.append(button);
        }

        $(`#${WAND_BUTTON_ID}`).off('click').on('click', () => this.open());
        $('#extensionsMenuButton').css('display', 'flex');
    },

    async open() {
        const settingsPanel = $('.extblocks_settings').first();
        if (!settingsPanel.length) {
            toastr.error('[ExtBlocks] Settings panel was not found.');
            return;
        }

        await SettingsService.refreshSettings();

        this.settingsPlaceholder = $('<div id="ExtBlocks-settings-placeholder" style="display:none;"></div>');
        settingsPanel.before(this.settingsPlaceholder);
        this.settingsPanel = settingsPanel.detach();
        this.popupRoot = $('<div class="ExtBlocks-wand-popup"></div>');
        extStates.openQuickPanelEditor = (editorFunc, blockId, isScoped) => this.openEditor(editorFunc, blockId, isScoped);
        extStates.openQuickPanelConfirm = (message, confirmHandler, options = {}) => this.showConfirm(message, confirmHandler, options);
        extStates.openQuickPanelForm = (contentHtml, saveHandler, options = {}) => this.showForm(contentHtml, saveHandler, options);

        await this.showSettingsView();

        await callGenericPopup(this.popupRoot, POPUP_TYPE.TEXT, '', {
            okButton: 'Close',
            large: true,
            wide: true,
            allowVerticalScrolling: true,
            leftAlign: true,
            onClose: () => this.cleanup(),
        });
    },

    async showSettingsView() {
        if (!this.popupRoot || !this.settingsPanel) {
            return;
        }

        this.popupRoot.empty().append(this.settingsPanel);
        this.expandSettingsDrawer();
        await SettingsService.refreshSettings();
        SettingsUI.refreshSetList();
        await ApiService.loadAPI();
        await MainUI.loadBlocks();
    },

    expandSettingsDrawer() {
        this.settingsPanel
            .find('>.inline-drawer > .inline-drawer-content')
            .stop(true, true)
            .show();

        this.settingsPanel
            .find('>.inline-drawer > .inline-drawer-header .inline-drawer-icon')
            .removeClass('down fa-circle-chevron-down')
            .addClass('up fa-circle-chevron-up');
    },

    async openEditor(editorFunc, blockId, isScoped) {
        if (!this.popupRoot) {
            await editorFunc(blockId, isScoped);
            return;
        }

        await editorFunc(blockId, isScoped, { inlineHost: this });
    },

    createActionBar(actions = []) {
        const header = $(`
            <div class="ExtBlocks-wand-editor-bar flex-container">
                <div class="menu_button menu_button_icon ExtBlocks-wand-back">
                    <i class="fa-solid fa-arrow-left"></i>
                    <span>Back</span>
                </div>
                <div class="flexGrow"></div>
            </div>
        `);

        header.find('.ExtBlocks-wand-back').on('click', async () => {
            await this.showSettingsView();
        });

        for (const action of actions) {
            const button = $('<div class="menu_button menu_button_icon"></div>');
            if (action.className) {
                button.addClass(action.className);
            }
            $('<i class="fa-solid"></i>').addClass(action.icon ?? 'fa-check').appendTo(button);
            $('<span></span>').text(action.text ?? '').appendTo(button);

            button.on('click', async () => {
                await action.handler();
            });

            header.append(button);
        }

        return header;
    },

    async showInlineView(contentHtml, actions = []) {
        if (!this.popupRoot || !this.settingsPanel) {
            return false;
        }

        this.settingsPanel.detach();
        this.popupRoot.empty().append(this.createActionBar(actions), contentHtml);
        return true;
    },

    async showEditor(editorHtml, saveHandler) {
        return await this.showInlineView(editorHtml, [
            {
                text: 'Save',
                icon: 'fa-save',
                handler: async () => {
                    await saveHandler();
                    await this.showSettingsView();
                },
            },
        ]);
    },

    async showConfirm(message, confirmHandler, options = {}) {
        const content = $('<div class="ExtBlocks-wand-inline-panel"><h3></h3><p></p></div>');
        content.find('h3').text(options.title ?? 'Confirm action');
        content.find('p').text(message);

        return await this.showInlineView(content, [
            {
                text: options.confirmText ?? 'Confirm',
                icon: options.confirmIcon ?? 'fa-check',
                className: options.danger ? 'redWarningBG' : '',
                handler: async () => {
                    const result = await confirmHandler();
                    if (result !== false) {
                        await this.showSettingsView();
                    }
                },
            },
        ]);
    },

    async showForm(contentHtml, saveHandler, options = {}) {
        return await this.showInlineView(contentHtml, [
            {
                text: options.saveText ?? 'Save',
                icon: options.saveIcon ?? 'fa-save',
                handler: async () => {
                    const result = await saveHandler(contentHtml);
                    if (result !== false) {
                        await this.showSettingsView();
                    }
                },
            },
        ]);
    },

    cleanup() {
        delete extStates.openQuickPanelEditor;
        delete extStates.openQuickPanelConfirm;
        delete extStates.openQuickPanelForm;

        if (this.settingsPanel && this.settingsPlaceholder) {
            this.settingsPlaceholder.replaceWith(this.settingsPanel);
        } else if (this.settingsPanel && !$.contains(document, this.settingsPanel[0])) {
            $('#extensions_settings').append(this.settingsPanel);
        }

        this.popupRoot = null;
        this.settingsPanel = null;
        this.settingsPlaceholder = null;
    },
};