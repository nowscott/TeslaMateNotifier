export type Template = 'markdown' | 'html';

export interface OutgoingMessage {
  title: string;
  content: string;
  template: Template;
}