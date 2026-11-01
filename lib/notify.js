const { htmlToMarkdown } = require('./markdown')
const HTMLParser = require('node-html-parser')
const { markdownv2 } = require('telegram-format')
const { getNoteContents, extractFirstImage, downloadImage }  = require('./onenote')
const { sendWithPush } = require('./push')

const fetch = require('superagent')

// => oneNoteClientUrl || oneNoteWebUrl
function getOneNoteAppUrlKey() {
  return `oneNote${process.env.ONENOTE_CLIENT || 'Client'}Url`
}

async function formatNoteBody(url) {
  let body = await getNoteContents(url)
  .then((page) => {
    // extract page body content from note
    const wrapper = HTMLParser.parse(page.content);
    // console.log(page.content)

    // remove images
    const el = wrapper.querySelector('div')

    if (el) {
      for (let img of el.querySelectorAll('img')) {
        console.log("removing image: ", img.getAttribute("alt"))
        img.remove()
      }
      return {
        body: htmlToMarkdown(el.toString()),
        source: getSourceLink(el)
      }
    }
    return { body: "", source: "" }
  })
  .catch(function (err) {
    console.error("formatNoteBody()", err)
    return { body: "", source: "" }
  })

  return body
}

/**
 * Get the source link from the note body
 * search el for text "Clipped from: " or "Source: "
 * if found, select the first href after that location
 *
 * @param {*} el
 * @returns
 */
const getSourceLink = (el) => {
  let text = el.innerText;
  let clippedFromIndex = text.indexOf('Clipped from: ');
  let sourceIndex = text.indexOf('Source: ');

  let link;
  let links = el.querySelectorAll('a');
  for (let i = 0; i < links.length; i++) {
      let linkPosition = text.indexOf(links[i].innerText);
      if ((clippedFromIndex !== -1 && clippedFromIndex < linkPosition) ||
          (sourceIndex !== -1 && sourceIndex < linkPosition)) {
          link = links[i].getAttribute('href');
          break;
      }
  }
  return link ? `Source: ${htmlToMarkdown(link)}` : "";
}

async function structureMessage(args) {
  const { note, titlePrefix, isLogin = false } = args;
  if (isLogin) {
    return {
      title: `Login`,
      body: note,
      type: 'link',
      url: 'https://microsoft.com/devicelogin'
    }
  }
  const {
    title,
    noteLinks,
    url,
    preview: { previewText, links }
  } = note

  const imageUrl = links && links.previewImageUrl ? links.previewImageUrl.href : null

  const content = await formatNoteBody(url);

  const isMsgTooLong = (titlePrefix.length + title.length + content.body.length) > 4096 + 22

  const previewBody = markdownv2.escape(previewText) + markdownv2.escape(`\n\n`) + content.source

  const appUrlKey = getOneNoteAppUrlKey()
  const appUrlObj = (noteLinks && noteLinks[appUrlKey]) || (noteLinks && noteLinks.oneNoteClientUrl) || (noteLinks && noteLinks.oneNoteWebUrl)

  return {
    prefix: titlePrefix,
    title,
    body: isMsgTooLong ? previewBody : content.body,
    type: 'link',
    url: appUrlObj ? appUrlObj.href : '',
    webUrl: noteLinks && noteLinks.oneNoteWebUrl ? noteLinks.oneNoteWebUrl.href : '',
    imageUrl,
    previewText
  }
}

/**
 * Send note to Pushbullet Client
 *
 * @param {*} note
 * @param {*} login - format note as device login dialog
 */
function push(note, icon = '🔒', login = false) {
  const msg = structureMessage({note, titlePrefix: icon, isLogin: login})

  return new Promise((resolve, reject) => {
    fetch
      .post(process.env.PUSHBULLET_PUSH)
      .set('Access-Token', process.env.PUSHBULLET_ACCESS_TOKEN)
      .set('Content-Type', `application/json`)
      .send(msg)
      .then(response => {
        if (response && response.ok) {
          console.log('Note Pushed!')
          resolve(response)
        } else {
          throw new Error(response)
        }
      })
      .catch(err => {
        console.error('push', err)
      })
  })
}

/**
 * Send note to Telegram Channel
 *
 * @param {*} note
 * @param {*} login - format note as device login dialog
 */
async function withTelegram(note, messageSettings, login = false) {
  const {
    titlePrefix,
    channelHandle = process.env.DEFAULT_TELEGRAM_CHANNEL,
    showEditLink = false,
    disablePreview = true,
  } = messageSettings
  const msg = await structureMessage({ note, titlePrefix, isLogin: login })

  return new Promise(async(resolve, reject) => {
    try {
      // Handle image processing independently
      let hasImage = false
      try {
        const noteContent = await getNoteContents(note.url)
        const imageInfo = extractFirstImage(noteContent.content)

        if (imageInfo?.imageUrl) {
          console.log('Found image in note, sending photo first')

          // Create caption with subject and alt text
          let caption = markdownv2.bold(markdownv2.escape(msg.prefix))
          caption += markdownv2.escape(`\n\n`)
          caption += markdownv2.underline(markdownv2.escape(msg.title))
          caption += markdownv2.escape(`\n\n`)

          // Use alt text if available, otherwise use preview text
          const captionText = imageInfo.altText || msg.previewText
          caption += markdownv2.escape(captionText)

          if(showEditLink) {
            caption += markdownv2.escape(`\n\n`)
            caption += markdownv2.url("Edit note", msg.webUrl)
          }

          // Download and send image with size limits
          const imageBuffer = await downloadImage(imageInfo.dataFullresSrc || imageInfo.imageUrl)
          await sendPhotoToTelegram(imageBuffer, caption, channelHandle)
          hasImage = true
        }
      } catch (imageErr) {
        console.warn('Image processing failed, continuing with text message:', imageErr.message)
        // Image processing failure doesn't affect text message flow
      }

      // Send note body text
      let text = markdownv2.bold(markdownv2.escape(msg.prefix))
      text += markdownv2.escape(`\n\n`)
      text += markdownv2.underline(markdownv2.escape(msg.title))
      text += markdownv2.escape(`\n\n`)
      text += msg.body

      if(showEditLink) {
        text += markdownv2.escape(`\n\n`)
        text += markdownv2.url("Edit note", msg.webUrl)
      }

      await sendNoteToTelegram(text, channelHandle, { disable_web_page_preview: disablePreview });

      resolve({
        status: 200,
        title: msg.title,
        body: msg.previewText,
        hasImage
      })
    } catch (err) {
      console.error('Title: ', msg.title)
      console.error('withTelegram', err.response?.body?.description || err.message)
      reject({
        status: 400,
        title: msg.title || 'Error',
        body: err.response?.body?.description || err.message,
      })
    }
  });
}

const sendNoteToTelegram = async(msg, channelHandle, requestArgs, escapeMsg = false) => {
  const standardRequest = {
    text: escapeMsg ? markdownv2.escape(msg) : msg,
    chat_id: channelHandle,
    disable_web_page_preview: true,
    parse_mode: 'MarkdownV2',
  }
  const baseUrl = process.env.TELEGRAM_URL.replace(
    '{NotifyerBotToken}',
    process.env.TELEGRAM_BOT_TOKEN
  )
  const urlPath = 'sendMessage';
  const request = requestArgs ? { ...standardRequest, ...requestArgs } : standardRequest;
  return new Promise((resolve, reject) => {
    fetch
    .get(`${baseUrl}/${urlPath}`)
    .send(request)
      .then(response => {
        if (response && response.ok) {
          console.log('Note Pushed!')
          resolve(response)
        } else {
          throw new Error(response)
        }
      })
      .catch(err => {
        reject(err);
      })
  })
}

/**
 * Send photo to Telegram channel using buffer
 * @param {Buffer} imageBuffer - Image buffer data
 * @param {string} caption - Photo caption in MarkdownV2 format
 * @param {string} channelHandle - Telegram channel ID
 * @returns {Promise} Telegram API response
 */
const sendPhotoToTelegram = async(imageBuffer, caption, channelHandle) => {
  const baseUrl = process.env.TELEGRAM_URL.replace(
    '{NotifyerBotToken}',
    process.env.TELEGRAM_BOT_TOKEN
  )
  const urlPath = 'sendPhoto';

  return new Promise((resolve, reject) => {
    fetch
      .post(`${baseUrl}/${urlPath}`)
      .field('chat_id', channelHandle)
      .field('caption', caption)
      .field('parse_mode', 'MarkdownV2')
      .attach('photo', imageBuffer, 'image.jpg')
      .timeout({ response: 30000, deadline: 45000 })
      .then(response => {
        if (response?.ok) {
          console.log('Photo Pushed!')
          resolve(response)
        } else {
          throw new Error(response)
        }
      })
      .catch(err => {
        reject(err);
      })
  })
}

/**
 * Dual Dispatcher: routes note reminders to Web Push, Telegram, or both
 * based on messageSettings.sendWithPush and messageSettings.sendWithTelegram.
 *
 * @param {Object} note Retrieved OneNote page with preview and links
 * @param {Object} messageSettings Schedule message settings
 * @returns {Promise<Object>} Combined dispatch result
 */
async function dispatchNote(note, messageSettings = {}) {
  const tasks = []

  // Default sendWithPush to true unless explicitly set to false
  if (messageSettings.sendWithPush !== false) {
    tasks.push(sendWithPush(note, messageSettings))
  }

  // Send to Telegram if sendWithTelegram is enabled (or if sendWithPush is false and channelHandle is provided)
  const shouldSendTelegram =
    messageSettings.sendWithTelegram === true ||
    (messageSettings.sendWithPush === false && Boolean(messageSettings.channelHandle))

  if (shouldSendTelegram) {
    tasks.push(withTelegram(note, messageSettings))
  }

  const results = await Promise.allSettled(tasks)
  const fulfilled = results.find((r) => r.status === 'fulfilled')

  if (fulfilled) {
    return fulfilled.value
  }

  const rejected = results.find((r) => r.status === 'rejected')
  if (rejected) {
    throw rejected.reason
  }

  return {
    status: 200,
    title: note.title,
    body: (note.preview && note.preview.previewText) || ''
  }
}

module.exports = {
  withPush: push,
  sendWithPush,
  withTelegram,
  dispatchNote,
  sendNoteToTelegram,
  sendPhotoToTelegram
}
