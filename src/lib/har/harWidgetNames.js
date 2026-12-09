/**
 * Widget-name resolution from the SAC contentLib STORY definition, ported from
 * parser.js. WidgetIds are UUIDs; human names live in the story content.
 *
 * In a .har the contentLib response body is inline. The body is the resource
 * object; depending on capture it may be wrapped in `resource` or have `cdata`
 * at the root, so we tolerate both.
 */
import { asObject } from './harClassify'

/** Is this slim entry a contentLib getContent STORY call? */
export function isContentLibStory(slim) {
  if (!/contentlib/i.test(slim?.url || '')) return false
  const body = slim.req
  return body?.action === 'getContent' && body?.data?.resourceType === 'STORY'
}

/**
 * Build a { widgetId -> displayName } map from a contentLib STORY response.
 *
 * The response is the resource object. Note that SAC double-encodes several
 * layers as JSON strings — `cdata`, `cdata.content`, and sometimes `app` /
 * `app.names` — so each layer is normalized with asObject() before descending.
 *
 * Names live at content.entities[].app.names: keys are JSON-array strings like
 * `[{"story":"storyID"},{"PageInputControlWidget":"<UUID>"}]`; the value is the
 * label and the LAST UUID in the array is the widget id. Story filters live at
 * entities[].data.uqmStoryFilters[] (icElementStringId + title).
 */
export function extractWidgetNames(responseBody) {
  const root = responseBody?.resource ?? responseBody
  const cdata = asObject(root?.cdata)
  const content = asObject(cdata?.content)
  const entities = content?.entities
  const map = {}
  if (!Array.isArray(entities)) return map

  for (const ent of entities) {
    const app = asObject(ent?.app)
    const names = asObject(app?.names)
    if (names) {
      for (const [key, label] of Object.entries(names)) {
        const uuid = lastUuidFromKey(key)
        if (uuid && typeof label === 'string') map[uuid] = label
      }
    }
    const data = asObject(ent?.data)
    const filters = data?.uqmStoryFilters
    if (Array.isArray(filters)) {
      for (const f of filters) {
        const id = f?.icElementStringId
        const title = titleOf(f?.title)
        if (id && title) map[id] = `Story Filter: ${title}`
      }
    }
  }
  return map
}

function lastUuidFromKey(key) {
  const arr = asObject(key)
  if (!Array.isArray(arr)) return null
  // each item is a single-entry object { someName: uuid }; take the last value.
  let last = null
  for (const item of arr) {
    if (item && typeof item === 'object') {
      const vals = Object.values(item)
      if (vals.length) last = vals[vals.length - 1]
    }
  }
  return typeof last === 'string' ? last : null
}

function titleOf(title) {
  if (typeof title === 'string') return title
  return title?.customTitle || title?.fallbackTitle || ''
}
