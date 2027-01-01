import { LitElement, html, TemplateResult, css, PropertyValues, CSSResultGroup } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { HassEntityState } from 'home-assistant-js-websocket';
import {
  HomeAssistant, // The main hass object — passed down from HA on every state change
  hasConfigOrEntityChanged, // Utility: returns true only when config or the tracked entity changed
  hasAction, // Utility: returns true when an ActionConfig is not 'none'
  ActionHandlerEvent, // Event type fired by the action-handler directive
  handleAction, // Utility: routes an action (toggle, more-info, navigate…) to the right HA call
  LovelaceCardEditor, // Interface your editor element must implement
  computeIcon, // Derives the MDI icon for an entity (falls back to domain default)
  computeDomain, // Returns the domain of an entity_id (e.g. 'light' for 'light.kitchen')
} from 'custom-card-helpers'; // Community-maintained helpers: https://github.com/custom-cards/custom-card-helpers

import type { ProjectorScreenCardConfig } from './types';

// Local action-handler directive — provides tap / hold / double-tap gesture support.
import { actionHandler } from './action-handler-directive';
import { localize } from './localize/localize';

// Registering with window.customCards makes your card appear in the Lovelace
// "Add Card" UI picker with a name and description. This array is shared by all
// custom cards on the page, so we guard with `|| []` before pushing.
interface WindowWithCustomCards extends Window {
  customCards: Array<{ type: string; name: string; description: string }>;
}

(window as unknown as WindowWithCustomCards).customCards =
  (window as unknown as WindowWithCustomCards).customCards || [];
(window as unknown as WindowWithCustomCards).customCards.push({
  type: 'projector-screen-card',
  name: 'Projector Screen Card',
  description: 'A custom card for controlling a projector screen in Home Assistant.',
});
@customElement('projector-screen-card')
export class ProjectorScreenCard extends LitElement {
  // getConfigElement is called by HA when the user opens the visual editor.
  // The dynamic import keeps the editor code out of the main bundle — it is only
  // loaded when actually needed, improving initial load time.
  public static async getConfigElement(): Promise<LovelaceCardEditor> {
    try {
      await import('./editor');
      const element = document.createElement('projector-screen-card-editor');
      return element;
    } catch (error) {
      console.error('Failed to load editor:', error);
      throw error;
    }
  }

  // getStubConfig returns a minimal valid config used when the user adds your
  // card from the picker without going through the editor first.
  // TODO: Add your required fields here so the card doesn't throw on first render.
  // Example: return { entity: 'light.living_room' };
  public static getStubConfig(): Record<string, unknown> {
    return {};
  }

  // `hass` is set by HA on every state change anywhere in the system.
  // `attribute: false` means it is set as a JS property, not an HTML attribute
  // (the object is too large to serialize as an attribute).
  // Lit will schedule a re-render whenever this property reference changes.
  @property({ attribute: false })
  declare hass: HomeAssistant;

  // `config` is private internal state set via setConfig().
  // Using @state (instead of @property) means it won't be exposed as a public
  // property but will still trigger re-renders when it changes.
  @state() private config!: ProjectorScreenCardConfig;

  // setConfig is called by HA whenever the YAML config changes (including from
  // the visual editor). It runs before the element is connected to the DOM, so
  // you can't access `this.hass` here — it may not be set yet.
  //
  // Good practices:
  //   • Throw an Error for truly invalid configs (HA will surface it as an error card).
  //   • Spread defaults first, then the user config on top — this lets users omit
  //     optional fields without your render() code needing null-checks everywhere.
  //   • Never call async operations here; use connectedCallback or firstUpdated instead.
  //
  // https://lit.dev/docs/components/properties/#accessors-custom
  public setConfig(config: ProjectorScreenCardConfig): void {
    // TODO: Validate required fields. For example:
    //   if (!config.entity) throw new Error('You must provide an entity.');
    if (!config) {
      throw new Error(localize('common.invalid_configuration'));
    }

    // Merge defaults with the user-supplied config.
    // TODO: Add your own defaults here for any optional config fields.
    this.config = {
      name: 'Projector Screen',
      ...config,
    };
  }

  // shouldUpdate is a performance gate — return false to skip rendering.
  //
  // `hasConfigOrEntityChanged` returns true when:
  //   • `config` changed, OR
  //   • the hass state for `config.entity` changed.
  //
  // This prevents unnecessary re-renders on every hass update (which fires for
  // every entity state change in the entire system, not just yours).
  //
  // TODO: If your card tracks multiple entities, replace this with a custom check
  // that watches all of them. Example:
  //
  //   if (!changedProps.has('hass')) return changedProps.has('config');
  //   const oldHass = changedProps.get('hass') as HomeAssistant;
  //   if (!oldHass) return true; // first hass update — always render
  //   return ['sensor.a', 'sensor.b'].some(id => oldHass.states[id] !== this.hass.states[id]);
  //
  // https://lit.dev/docs/components/lifecycle/#reactive-update-cycle-performing
  protected shouldUpdate(changedProps: PropertyValues): boolean {
    if (!this.config) {
      return false;
    }

    return hasConfigOrEntityChanged(this, changedProps, false);
  }

  // render() is called by Lit whenever shouldUpdate() returns true.
  // It must be a pure function of `this.config` and `this.hass` — no side effects.
  //
  // Pattern used here:
  //   1. Guard clauses first (loading / error states) — bail out early.
  //   2. Derive everything you need from config/hass into local consts.
  //   3. Return a single html`` template at the end.
  //
  // Returning `void` (or nothing) renders nothing; HA won't show an error.
  // Use `_showWarning` / `_showError` to surface problems to the user instead.
  //
  // https://lit.dev/docs/components/rendering/
  protected render(): TemplateResult | void {
    // TODO: Add any card-specific guards here — e.g. check for a required
    // config field before trying to use it.

    // `hass` is set asynchronously after the element is created.
    // Showing a skeleton avoids a flash of broken content on first load.
    if (!this.hass) {
      return this._renderSkeleton();
    }

    if (!this.config.entity) {
      return this._showError('No entity defined');
    }

    if (computeDomain(this.config.entity) !== 'cover') {
      return this._showError(`Entity is not a cover: ${this.config.entity}`);
    }

    const stateObj = this.hass.states[this.config.entity];
    if (!stateObj) {
      return this._showError(`Entity not found: ${this.config.entity}`);
    }

    const actionHandlerConfig = {
      hasHold: hasAction(this.config.hold_action),
      hasDoubleClick: hasAction(this.config.double_tap_action),
      repeat: this.config.hold_action?.repeat,
      repeatLimit: this.config.hold_action?.repeat_limit,
      isMomentary: !!(this.config.press_action || this.config.release_action),
      disableKbd: false,
    };

    const accentColor = this.config.accent_color;
    const inlineStyle = accentColor
      ? `--card-accent-color: rgb(${accentColor[0]},${accentColor[1]},${accentColor[2]});`
      : '';

    return html`
      <ha-card
        .header=${this.config.name}
        @action=${this._handleAction}
        ${actionHandler(actionHandlerConfig)}
        .config=${this.config}
        tabindex="0"
        .label=${`Projector Screen: ${this.config.entity}`}
        class="clickable-card vertical"
        style=${inlineStyle}
      >
        ${this._renderContent(stateObj)}
        <ha-ripple
          .disabled=${
            !hasAction(this.config.tap_action) &&
            !hasAction(this.config.hold_action) &&
            !hasAction(this.config.double_tap_action)
          }
        ></ha-ripple>
      </ha-card>
    `;
  }

  private _renderSkeleton(): TemplateResult {
    return html`
      <ha-card>
        <div class="card-content skeleton-content">
          <div class="skeleton-row">
            <div class="skeleton skeleton-icon"></div>
            <div class="skeleton-text-block">
              <div class="skeleton skeleton-name"></div>
              <div class="skeleton skeleton-state"></div>
            </div>
          </div>
          <div class="skeleton skeleton-attr"></div>
          <div class="skeleton skeleton-attr skeleton-attr--short"></div>
        </div>
      </ha-card>
    `;
  }

  // _renderContent separates layout logic from the main render() method.
  // Splitting complex templates into private helper methods keeps render()
  // readable at a glance. Each helper should have a single responsibility.
  private _renderContent(stateObj: HassEntityState): TemplateResult {
    return html`
      <div class="card-content">
        ${this._renderEntityRow(stateObj)} ${this._renderAttributes(stateObj)} ${this._renderActionButtons(stateObj)}
      </div>
    `;
  }

  // _renderEntityRow shows the entity's icon, name, and state in a single row.
  private _renderEntityRow(stateObj: HassEntityState): TemplateResult {
    return html`
      <div class="entity-row clickable-row" @click=${this._handleEntityClick}>
        <div class="icon">
          <ha-icon .icon=${computeIcon(stateObj, this.config.icon)}></ha-icon>
        </div>
        <div class="entity-info">
          <div class="name">${this.hass.formatEntityName?.(stateObj) ?? ''}</div>
          <div class="state">${this.hass.formatEntityState?.(stateObj) ?? ''}</div>
        </div>
        <div class="entity-actions"><div class="toggle-hint">Tap to toggle</div></div>
      </div>
    `;
  }

  // _handleAction is wired to the `@action` DOM event emitted by the
  // action-handler directive. `handleAction` from custom-card-helpers reads
  // ev.detail.action ('tap' | 'hold' | 'double_tap') and executes whichever
  // ActionConfig the user configured (navigate, more-info, call-service, etc.).
  //
  // TODO: You can intercept specific actions here before delegating, e.g.
  //   if (ev.detail.action === 'tap') { /* custom tap logic */ return; }
  private _handleAction(ev: ActionHandlerEvent): void {
    if (this.hass && this.config && ev.detail.action) {
      handleAction(this, this.hass, this.config, ev.detail.action);
    }
  }

  // _handleEntityClick demonstrates direct service calls without going through
  // the configured tap_action. It shows how to branch on entity domain and call
  // the appropriate HA service.
  //
  // In a real card you'd typically rely on handleAction() with tap_action instead
  // of writing domain-specific logic here — this is for educational purposes.
  private _handleEntityClick(ev: Event): void {
    ev.stopPropagation();
    if (!this.config.entity || !this.hass) return;

    const stateObj = this.hass.states[this.config.entity];
    if (!stateObj) return;

    const coverState = stateObj.state;
    const service = coverState === 'open' ? 'close_cover' : 'open_cover';
    this._callService('cover', service, { entity_id: this.config.entity });
  }

  private _callService(domain: string, service: string, serviceData: Record<string, unknown>): void {
    this.hass.callService(domain, service, serviceData);
  }

  private _showMoreInfo(entityId: string): void {
    const event = new Event('hass-more-info', {
      bubbles: true,
      composed: true,
    });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (event as any).detail = { entityId };
    this.dispatchEvent(event);
  }

  private _showWarning(warning: string): TemplateResult {
    return html` <hui-warning>${warning}</hui-warning> `;
  }

  private _showError(error: string): TemplateResult {
    const errorCard = document.createElement('hui-error-card');
    errorCard.setConfig({
      type: 'error',
      error,
      origConfig: this.config,
    });

    return html` ${errorCard} `;
  }

  // _renderAttributes shows a subset of entity attributes.
  private _renderAttributes(stateObj: HassEntityState): TemplateResult {
    const importantAttrs = ['is_closed', 'current_position'];
    const attrs = Object.entries(stateObj.attributes).filter(([key, _]) => importantAttrs.includes(key));

    if (attrs.length === 0) {
      return html``;
    }

    return html`
      <div class="attributes">
        <strong>Attributes:</strong>
        ${attrs.map(
          ([key, value]) => html`
            <div class="attribute">
              <span class="attr-key">${key.replace(/_/g, ' ')}:</span>
              <span class="attr-value">${value}</span>
            </div>
          `,
        )}
      </div>
    `;
  }

  // _renderActionButtons exists purely to demonstrate the different action
  // mechanisms available in HA custom cards. In a production card you would
  // replace (or remove) this section with domain-appropriate controls.
  // TODO: Remove or replace this method with the controls your card actually needs.
  private _renderActionButtons(stateObj: HassEntityState): TemplateResult {
    return html`
      <div class="action-buttons">
        <div class="action-section">
          <h4>Action Examples:</h4>

          <button
            class="action-button primary"
            @click=${() => this._showMoreInfo(stateObj.entity_id)}
            title="Tap Action: More Info"
          >
            <ha-icon icon="mdi:information"></ha-icon>
            More Info
          </button>

          <button
            class="action-button toggle"
            @click=${() => this._callService('cover', 'open_cover', { entity_id: stateObj.entity_id })}
          >
            <ha-icon icon="mdi:arrow-up"></ha-icon>
            Open
          </button>

          <button
            class="action-button toggle"
            @click=${() => this._callService('cover', 'close_cover', { entity_id: stateObj.entity_id })}
          >
            <ha-icon icon="mdi:arrow-down"></ha-icon>
            Close
          </button>
        </div>
      </div>
    `;
  }

  private _getConfiguredActions(): string {
    const actions = [];
    if (this.config.tap_action && this.config.tap_action.action !== 'none') {
      actions.push(`Tap: ${this.config.tap_action.action}`);
    }
    if (this.config.hold_action && this.config.hold_action.action !== 'none') {
      actions.push(`Hold: ${this.config.hold_action.action}`);
    }
    if (this.config.double_tap_action && this.config.double_tap_action.action !== 'none') {
      actions.push(`Double-tap: ${this.config.double_tap_action.action}`);
    }
    return actions.length > 0 ? actions.join(', ') : 'None configured';
  }

  // Styles are encapsulated inside the Shadow DOM — they cannot leak out and
  // external page styles cannot leak in (except for CSS custom properties).
  //
  // Use HA's CSS custom properties (e.g. `--primary-color`, `--divider-color`)
  // so your card automatically adapts to the user's chosen theme.
  // Full property list: https://github.com/home-assistant/frontend/blob/dev/src/resources/ha-style.ts
  //
  // TODO: Replace the demo styles below with styles for your own card layout.
  // https://lit.dev/docs/components/styles/
  static get styles(): CSSResultGroup {
    return css`
      .card-content {
        padding: 16px;
      }

      /* Enhanced cursor and interaction styles */
      .clickable-card {
        cursor: pointer;
        transition: all 0.2s ease-in-out;
      }

      .clickable-card:hover {
        box-shadow: 0 4px 8px rgba(0, 0, 0, 0.1);
        transform: translateY(-1px);
      }

      .clickable-card:active {
        transform: translateY(0);
        box-shadow: 0 2px 4px rgba(0, 0, 0, 0.1);
      }

      .clickable-row {
        cursor: pointer;
        border-radius: 8px;
        padding: 8px;
        margin: -8px;
        transition: background-color 0.2s ease-in-out;
      }

      .clickable-row:hover {
        background-color: var(--secondary-background-color);
      }

      .clickable-row:active {
        background-color: var(--divider-color);
      }

      .entity-row {
        display: flex;
        align-items: center;
        margin-bottom: 16px;
        position: relative;
      }

      .icon {
        margin-right: 16px;
        color: var(--card-accent-color, var(--state-icon-color, var(--state-icon-active-color)));
        transition: color 0.2s ease-in-out;
      }

      .clickable-row:hover .icon {
        color: var(--card-accent-color, var(--primary-color));
      }

      .icon ha-icon {
        width: 24px;
        height: 24px;
      }

      .entity-info {
        flex: 1;
      }

      .entity-actions {
        opacity: 0;
        transition: opacity 0.2s ease-in-out;
        font-size: 12px;
        color: var(--secondary-text-color);
      }

      .entity-row:hover .entity-actions {
        opacity: 1;
      }

      .toggle-hint {
        font-style: italic;
      }

      .name {
        font-weight: 500;
        font-size: 16px;
        color: var(--primary-text-color);
        margin-bottom: 4px;
      }

      .state {
        font-size: 14px;
        color: var(--secondary-text-color);
      }

      .attributes {
        margin: 16px 0;
        padding: 12px;
        background: var(--secondary-background-color);
        border-radius: 8px;
      }

      .attribute {
        display: flex;
        justify-content: space-between;
        margin-bottom: 4px;
      }

      .attribute:last-child {
        margin-bottom: 0;
      }

      .attr-key {
        text-transform: capitalize;
        color: var(--secondary-text-color);
      }

      .attr-value {
        font-weight: 500;
        color: var(--primary-text-color);
      }

      /* Action buttons styling */
      .action-buttons {
        margin: 16px 0;
        padding: 16px;
        background: var(--card-background-color);
        border: 1px solid var(--divider-color);
        border-radius: 8px;
      }

      .action-section h4 {
        margin: 0 0 12px 0;
        color: var(--primary-text-color);
        font-size: 14px;
        font-weight: 500;
      }

      .action-button {
        display: inline-flex;
        align-items: center;
        gap: 8px;
        padding: 8px 12px;
        margin: 4px 4px 4px 0;
        border: none;
        border-radius: 16px;
        font-size: 12px;
        font-weight: 500;
        cursor: pointer;
        transition: all 0.2s ease-in-out;
        text-transform: uppercase;
        letter-spacing: 0.5px;
        vertical-align: middle;
      }

      .action-button ha-icon {
        display: block;
        margin: 0;
      }

      .action-button.primary {
        background: var(--primary-color);
        color: var(--text-primary-color);
      }

      .action-button.primary:hover {
        background: var(--primary-color);
        filter: brightness(1.1);
        transform: translateY(-1px);
        box-shadow: 0 2px 8px rgba(0, 0, 0, 0.2);
      }

      .action-button.toggle {
        background: var(--success-color, #4caf50);
        color: white;
      }

      .action-button.toggle:hover {
        background: var(--success-color, #45a049);
        transform: translateY(-1px);
        box-shadow: 0 2px 8px rgba(76, 175, 80, 0.3);
      }

      .action-button:active {
        transform: translateY(0);
        box-shadow: 0 1px 3px rgba(0, 0, 0, 0.2);
      }

      /* ── Skeleton / loading UI ───────────────────────────────── */
      @keyframes skeleton-pulse {
        0%,
        100% {
          opacity: 1;
        }
        50% {
          opacity: 0.4;
        }
      }
      .skeleton {
        border-radius: 4px;
        background: var(--divider-color);
        animation: skeleton-pulse 1.4s ease-in-out infinite;
      }
      .skeleton-content {
        pointer-events: none;
      }
      .skeleton-row {
        display: flex;
        align-items: center;
        gap: 16px;
        margin-bottom: 16px;
      }
      .skeleton-icon {
        width: 40px;
        height: 40px;
        border-radius: 50%;
        flex-shrink: 0;
      }
      .skeleton-text-block {
        flex: 1;
        display: flex;
        flex-direction: column;
        gap: 8px;
      }
      .skeleton-name {
        height: 16px;
        width: 55%;
      }
      .skeleton-state {
        height: 13px;
        width: 35%;
      }
      .skeleton-attr {
        height: 12px;
        width: 80%;
        margin-bottom: 8px;
      }
      .skeleton-attr--short {
        width: 55%;
      }

      /* ── Theme-aware CSS custom properties ───────────────────── */
      :host {
        --card-accent-color: var(--primary-color);
      }

      /* ── Responsive ─────────────────────────────────────────── */
      @media (max-width: 600px) {
        .action-button {
          font-size: 11px;
          padding: 6px 10px;
        }
        .entity-row {
          margin-bottom: 12px;
        }
        .action-buttons {
          margin: 12px 0;
          padding: 12px;
        }
      }
    `;
  }
}
