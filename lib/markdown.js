const telegramifyMarkdown = require('telegramify-markdown')
const { markdownv2 } = require('telegram-format')
const TurndownService = require('turndown/lib/turndown.umd')

const turndownService = new TurndownService()
turndownService.addRule('onenoteToMarkdown', {
  filter: ['span', 'p'],
  replacement: function (content, node, options) {
    content = escapedMarkdown(content)

    const style = node._attrsByQName.style

    if (style) {
      const isHighlighted =
        style.data.includes('yellow') || style.data.includes('underline')
      const isQuote = style.data.includes('Consolas')

      if (isQuote) {
        return options.fence + content + options.fence
      }
      if (isHighlighted) {
        return '`' + content + '`'
      }
      if (style.data.includes('bold')) {
        return options.strongDelimiter + content + options.strongDelimiter
      }
      if (style.data.includes('italic')) {
        return options.emDelimiter + content + options.emDelimiter
      }
    }
    return content
  }
})

turndownService.addRule('formatParagraphs', {
  filter: 'p',
  replacement: function (content) {
    content = escapedMarkdown(content)

    return '\n' + content + '\n'
  }
})

function escapedMarkdown(text) {
  // escape telegram reserved character
  const re = /\-/g
  return text ? text.replace(re, `\-`) : ''
}

function format(text) {
  return telegramifyMarkdown(turndownService.turndown(text))
}

/**
 * Formats a structured note message into a Telegram MarkdownV2 text string.
 * Keeps Telegram MarkdownV2 syntax/escaping decoupled from transport in lib/notify.js.
 */
function buildTelegramNoteText(msg, showEditLink = false) {
  let text = markdownv2.bold(markdownv2.escape(msg.prefix))
  text += markdownv2.escape('\n\n')
  text += markdownv2.underline(markdownv2.escape(msg.title))
  text += markdownv2.escape('\n\n')
  text += msg.body

  if (showEditLink && msg.webUrl) {
    text += markdownv2.escape('\n\n')
    text += markdownv2.url('Edit note', msg.webUrl)
  }

  return text
}

/**
 * Formats a photo caption into a Telegram MarkdownV2 text string.
 */
function buildTelegramPhotoCaption(msg, imageInfo, showEditLink = false) {
  let caption = markdownv2.bold(markdownv2.escape(msg.prefix))
  caption += markdownv2.escape('\n\n')
  caption += markdownv2.underline(markdownv2.escape(msg.title))
  caption += markdownv2.escape('\n\n')

  const captionText = (imageInfo && imageInfo.altText) || msg.previewText || ''
  caption += markdownv2.escape(captionText)

  if (showEditLink && msg.webUrl) {
    caption += markdownv2.escape('\n\n')
    caption += markdownv2.url('Edit note', msg.webUrl)
  }

  return caption
}

module.exports = {
  htmlToMarkdown: format,
  formatTelegramMarkdown: format,
  escapeTelegram: markdownv2.escape,
  buildTelegramNoteText,
  buildTelegramPhotoCaption
}
