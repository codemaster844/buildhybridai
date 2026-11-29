import type { JSX } from 'preact';

type Detail<V> = { value: V; reason: string; source: string; returnValue?: string };
type UiEvent<V> = CustomEvent<Detail<V>>;
type Part = JSX.HTMLAttributes<HTMLElement> & { 'as-child'?: boolean; for?: string; 'data-agent-confirm'?: string; 'data-agent-secret'?: boolean };

declare module 'preact' {
  namespace JSX {
    interface IntrinsicElements {
      'ui-segmented-control': Part & {
        value?: string;
        disabled?: boolean;
        onvaluechange?: (e: UiEvent<string | null>) => void;
      };
      'ui-segmented-control-item': Part & { value: string; disabled?: boolean };
      'ui-segmented-control-indicator': Part;
      'ui-field': Part & { invalid?: boolean; disabled?: boolean; name?: string };
      'ui-field-label': Part;
      'ui-field-description': Part;
      'ui-switch': Part & {
        checked?: boolean;
        disabled?: boolean;
        name?: string;
        oncheckedchange?: (e: UiEvent<boolean>) => void;
      };
      'ui-switch-thumb': Part;
      'ui-toggle': Part & {
        pressed?: boolean;
        disabled?: boolean;
        onpressedchange?: (e: UiEvent<boolean>) => void;
      };
      'ui-dialog': Part & {
        open?: boolean;
        modal?: boolean | 'trap-focus';
        onopenchange?: (e: UiEvent<boolean>) => void;
      };
      'ui-dialog-content': Part & { 'initial-focus'?: string; 'final-focus'?: string };
      'ui-dialog-title': Part;
      'ui-dialog-description': Part;
      'ui-dialog-close': Part & { value?: string };
      'ui-popover': Part & { open?: boolean; onopenchange?: (e: UiEvent<boolean>) => void };
      'ui-popover-trigger': Part;
      'ui-popover-content': Part & {
        side?: 'top' | 'bottom' | 'left' | 'right';
        align?: 'start' | 'center' | 'end';
        'side-offset'?: number;
        'collision-padding'?: number;
        'initial-focus'?: string;
      };
      'ui-popover-title': Part;
      'ui-alert-dialog': Part & { open?: boolean; onopenchange?: (e: UiEvent<boolean>) => void };
      'ui-alert-dialog-content': Part & { 'initial-focus'?: string };
      'ui-alert-dialog-title': Part;
      'ui-alert-dialog-description': Part;
      'ui-alert-dialog-close': Part & { value?: string };
      'ui-popover-close': Part;
      'ui-button': Part & { disabled?: boolean; 'focusable-when-disabled'?: boolean; 'pending-announcement'?: string };
      'ui-input': Part & { onvaluechange?: (e: UiEvent<string>) => void };
      'ui-textarea': Part & { 'auto-resize'?: boolean; onvaluechange?: (e: UiEvent<string>) => void };
    }
  }
}
