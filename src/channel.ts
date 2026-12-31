import type { OutgoingMessage } from './messages/types.js';
import type { Target } from './delivery.js';

export function clip(value: string, limit: number, bytes = false) {
  const size = (s: string) => (bytes ? Buffer.byteLength(s) : s.length);
  if (size(value) <= limit) return value;
  let out = '',
    count = size('…');
  for (const ch of value) {
    count += size(ch);
    if (count > limit) break;
    out += ch;
  }
  return out.trimEnd() + '…';
}
const escape = (s: string) => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
function asText(msg: OutgoingMessage) {
  const markdown =
    msg.markdown ??
    (msg.template === 'markdown'
      ? msg.content
      : msg.content
          .replace(/<!--route-->[\s\S]*?<!--endroute-->/g, '')
          .replace(/<br\s*\/?>|<\/(div|tr|p)>/gi, '\n')
          .replace(/<[^>]+>/g, ' ')
          .replace(/&amp;/g, '&')
          .replace(/&lt;/g, '<')
          .replace(/&gt;/g, '>'));
  return markdown
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)]+)\)/g, '$1 $2')
    .replace(/^#{1,4} |\*\*|^---$/gm, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

// 预览和投递使用相同的正文生成逻辑，凭据只在发送时注入。
export function render(c: Target, msg: OutgoingMessage) {
  const title = clip((c.prefix ?? '') + msg.title, c.type === 'serverchan' ? 32 : 100);
  const short = c.style === 'compact';
  const raw = asText(msg);
  let text = short ? raw.split('\n').filter(Boolean).slice(0, 6).join('\n') : raw;
  if (c.footer) text += '\n\n' + c.footer;
  const source = msg.markdown ?? (msg.template === 'markdown' ? msg.content : undefined);
  const markdown = !short && source ? source + (c.footer ? '\n\n' + c.footer : '') : text;
  const notes: string[] = [];
  let content = text,
    format = 'text',
    limit = 4000,
    bytes = false;
  switch (c.type) {
    case 'pushplus': {
      limit = 20000;
      format = c.style === 'markdown' ? 'markdown' : c.style === 'text' ? 'txt' : short ? 'html' : msg.template;
      if (format === 'html') {
        let rich = msg.content;
        if (c.accent) rich = rich.replaceAll('#2563eb', c.accent).replaceAll('#3b82f6', c.accent);
        const noMap = rich.replace(/<!--route-->[\s\S]*?<!--endroute-->/g, '');
        const foot = c.footer ? '<p>' + escape(c.footer) + '</p>' : '';
        if (c.hideMap || rich.length + foot.length > limit) {
          if (noMap !== rich) notes.push('已省略路线图');
          rich = noMap;
        }
        content = rich.replaceAll('<!--route-->', '').replaceAll('<!--endroute-->', '') + foot;
        if (short || msg.template !== 'html' || content.length > limit) {
          if (!short) notes.push('改用简洁卡片');
          content =
            '<div style="padding:14px;border-left:4px solid ' +
            (c.accent ?? '#087e72') +
            ';line-height:1.8">' +
            escape(text).replaceAll('\n', '<br>') +
            '</div>';
        }
        if (content.length > limit) {
          content = text;
          format = 'txt';
          notes.push('改用纯文本');
        }
      } else if (format === 'markdown') content = markdown;
      break;
    }
    case 'telegram':
      limit = 4096;
      content = title + '\n' + text;
      format = c.style === 'text' ? 'text' : 'Telegram HTML';
      break;
    case 'bark':
      limit = 3000;
      bytes = true;
      break;
    case 'wecom':
    case 'dingtalk':
      format = c.style === 'text' ? 'text' : 'markdown';
      bytes = true;
      limit = format === 'text' ? 2048 : 4000;
      content = format === 'text' ? title + '\n' + text : '**' + title + '**\n\n' + markdown;
      break;
    case 'feishu':
      format = c.style === 'text' ? 'text' : 'interactive';
      limit = 12000;
      bytes = true;
      if (format === 'text') content = title + '\n' + text;
      break;
    case 'serverchan':
      format = 'markdown';
      content = c.style === 'text' ? text : markdown;
      limit = 15000;
      break;
    case 'webhook':
      if (!c.style || c.style === 'auto') {
        content = msg.content.replaceAll('<!--route-->', '').replaceAll('<!--endroute-->', '');
        format = msg.template;
        if (c.footer) content += format === 'html' ? '<p>' + escape(c.footer) + '</p>' : '\n' + c.footer;
      }
      limit = 0;
      break;
  }
  const count = (v: string) => (bytes ? Buffer.byteLength(v) : v.length);
  if (limit && count(content) > limit) {
    content = clip(content, limit, bytes);
    notes.push('已按渠道预算截短');
  }
  const size = count(content);
  let body: object;
  switch (c.type) {
    case 'pushplus':
      body = { title, content, template: format };
      break;
    case 'bark':
      body = { title, body: content, group: 'TeslaMate', ...(c.sound ? { sound: c.sound } : {}) };
      break;
    case 'telegram':
      body =
        format === 'text'
          ? { text: content }
          : {
              parse_mode: 'HTML',
              text: '<b>' + escape(title) + '</b>' + escape(content.slice(title.length)),
              link_preview_options: { is_disabled: true },
            };
      break;
    case 'dingtalk':
      body =
        format === 'markdown'
          ? { msgtype: format, markdown: { title, text: content } }
          : { msgtype: 'text', text: { content } };
      break;
    case 'wecom':
      body = { msgtype: format, [format]: { content } };
      break;
    case 'feishu':
      body =
        format === 'interactive'
          ? {
              msg_type: 'interactive',
              card: {
                header: { template: 'turquoise', title: { tag: 'plain_text', content: title } },
                elements: [{ tag: 'div', text: { tag: 'plain_text', content } }],
              },
            }
          : { msg_type: 'text', content: { text: content } };
      break;
    case 'serverchan':
      body = { title, desp: content };
      break;
    case 'webhook':
      body = { title, content, template: format };
      break;
  }
  return { title, content, format, notes, size, limit, unit: bytes ? '字节' : '字符', body };
}
