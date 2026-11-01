/**
 * Table Details
 * @user {String} primary key
 * @cache {String} cache store contents
 * @onenote {String} local storage contents
 * @onenote_section_count {String} local storage contents
 * @pushSubscriptions {String} serialized JSON array of Web Push subscriptions
 */

const { DynamoDBClient } = require('@aws-sdk/client-dynamodb')
const { DynamoDBDocumentClient, GetCommand, UpdateCommand } = require('@aws-sdk/lib-dynamodb')

const client = new DynamoDBClient({ region: process.env.REGION || 'ap-southeast-2' })
const documentClient = DynamoDBDocumentClient.from(client)

/**
 * Instead of purpose written methods for each attribute, this generic wrapper
 * uses the itemName to generate the appropriate `get` syntax.
 * @param {*} itemName column name
 * @param {*} parse return as parsed JSON
 *
 * @returns {String|JSON} Retrieved data or null
 */
async function getItem(itemName, parse = false) {
  const params = {
    TableName: process.env.DYNAMODB_TABLE,
    Key: {
      user: process.env.DEFAULT_USER // Partition Key/Value
    },
    ProjectionExpression: itemName // Specify attribute to retrieve
  }

  try {
    const data = await documentClient.send(new GetCommand(params))

    // Check if item exists and has the requested attribute
    if (!data.Item || data.Item[itemName] === undefined) {
      return null
    }

    const itemValue = data.Item[itemName]

    // Handle empty or null values
    if (itemValue === null || itemValue === undefined) {
      return null
    }

    if (parse && typeof itemValue === 'string') {
      return JSON.parse(itemValue)
    }

    return itemValue
  } catch (err) {
    console.error(`Error getting db item: '${itemName}'`)
    console.error(err)
    throw err
  }
}

/**
 * Instead of purpose written methods for each attribute, this generic wrapper
 * uses the itemName to generate the appropriate `update` syntax.
 *
 * @param {*} itemName attribute to update
 * @param {*} data to update
 */
async function setItem(itemName, data) {
  const params = {
    TableName: process.env.DYNAMODB_TABLE,
    Key: {
      user: process.env.DEFAULT_USER
    },
    UpdateExpression: `set ${itemName} = :${itemName}`,
    ExpressionAttributeValues: {
      [`:${itemName}`]: data
    }
  }

  try {
    const result = await documentClient.send(new UpdateCommand(params))
    return result
  } catch (err) {
    console.error(`Error setting db item: '${itemName}'`)
    console.error(err)
    throw err
  }
}

/**
 * Retrieve all active Web Push subscriptions for the user.
 * @returns {Promise<Array>} Array of subscription objects
 */
async function getSubscriptions() {
  const subs = await getItem('pushSubscriptions', true)
  return Array.isArray(subs) ? subs : []
}

/**
 * Register or update a Web Push subscription (deduplicated by endpoint).
 * @param {Object} subscription Web Push subscription object
 * @returns {Promise<Array>} Updated subscriptions array
 */
async function addSubscription(subscription) {
  if (!subscription || !subscription.endpoint) {
    throw new Error('Invalid push subscription: missing endpoint')
  }

  const current = await getSubscriptions()
  const entry = {
    ...subscription,
    updatedAt: new Date().toISOString()
  }

  const existingIndex = current.findIndex((s) => s.endpoint === subscription.endpoint)
  if (existingIndex >= 0) {
    current[existingIndex] = { ...current[existingIndex], ...entry }
  } else {
    entry.createdAt = entry.updatedAt
    current.push(entry)
  }

  await setItem('pushSubscriptions', JSON.stringify(current))
  return current
}

/**
 * Remove a Web Push subscription by endpoint (e.g. when unsubscribed or 410 Gone).
 * @param {String} endpoint Subscription endpoint URL
 * @returns {Promise<Array>} Remaining subscriptions array
 */
async function removeSubscription(endpoint) {
  const current = await getSubscriptions()
  const filtered = current.filter((s) => s.endpoint !== endpoint)
  await setItem('pushSubscriptions', JSON.stringify(filtered))
  return filtered
}

module.exports = {
  getItem,
  setItem,
  getSubscriptions,
  addSubscription,
  removeSubscription
}
