// One list of the media the chat can show inline. TextInput decides an attachment's kind
// with it and MessageBubble decides how a link renders, so the two cannot drift apart.
export const IMAGE_EXTS = /\.(png|jpg|jpeg|gif|webp|svg|bmp)(\?|$)/i
export const VIDEO_EXTS = /\.(mp4|mov|webm|m4v)(\?|$)/i
