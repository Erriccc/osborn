// One list of the media the chat can show inline. TextInput decides an attachment's kind
// (and the picker's video extensions) with it and MessageBubble decides how a link renders,
// so they cannot drift apart.
const VIDEO_EXT_LIST = ['mp4', 'mov', 'webm', 'm4v']
export const IMAGE_EXTS = /\.(png|jpg|jpeg|gif|webp|svg|bmp)(\?|$)/i
export const VIDEO_EXTS = new RegExp(`\\.(${VIDEO_EXT_LIST.join('|')})(\\?|$)`, 'i')
export const VIDEO_ACCEPT = VIDEO_EXT_LIST.map((e) => `.${e}`).join(',')
