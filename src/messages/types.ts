export type Template = 'markdown' | 'html';

export interface OutgoingMessage {
  title: string;
  content: string;
  markdown?: string;
  template: Template;
}