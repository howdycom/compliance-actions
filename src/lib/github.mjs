/**
 * Minimal GitHub REST client. Every request is scoped to one repository, and
 * the only write it offers is a commit status.
 */

const USER_AGENT = 'howdycom-compliance-actions'
const PER_PAGE = 100

export class GitHubError extends Error {
  /**
   * @param {string} message
   * @param {number} status
   */
  constructor(message, status) {
    super(message)
    this.status = status
  }

  /** Rate limits, server errors and network failures are worth a retry. */
  get transient() {
    return this.status === 0 || this.status === 429 || this.status >= 500 || (this.status === 403 && /rate limit/i.test(this.message))
  }
}

export class GitHub {
  /**
   * @param {object} options
   * @param {string} options.repository owner/name
   * @param {string} options.token
   * @param {string} [options.apiUrl]
   * @param {typeof fetch} [options.fetchImpl]
   */
  constructor({ repository, token, apiUrl = 'https://api.github.com', fetchImpl }) {
    if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository)) {
      throw new Error(`Invalid repository: ${JSON.stringify(repository)}`)
    }
    if (!token) throw new Error('A GitHub token is required.')
    this.repository = repository
    this.token = token
    this.apiUrl = apiUrl.replace(/\/$/, '')
    this.fetch = fetchImpl ?? globalThis.fetch
  }

  /**
   * @param {string} method
   * @param {string} path relative to the repository, or absolute when it starts with "/"
   * @param {unknown} [body]
   * @returns {Promise<any>}
   */
  async request(method, path, body) {
    const url = path.startsWith('/')
      ? `${this.apiUrl}${path}`
      : `${this.apiUrl}/repos/${this.repository}${path ? `/${path}` : ''}`
    let response
    try {
      response = await this.fetch(url, {
        method,
        headers: {
          accept: 'application/vnd.github+json',
          authorization: `Bearer ${this.token}`,
          'user-agent': USER_AGENT,
          'x-github-api-version': '2022-11-28',
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      })
    } catch (error) {
      throw new GitHubError(`${method} ${path}: ${error instanceof Error ? error.message : String(error)}`, 0)
    }
    if (!response.ok) {
      const text = (await response.text()).slice(0, 300)
      throw new GitHubError(`${method} ${path}: HTTP ${response.status} ${text}`, response.status)
    }
    return response.status === 204 ? null : response.json()
  }

  /**
   * @param {string} path
   * @returns {Promise<any>}
   */
  get(path) {
    return this.request('GET', path)
  }

  /**
   * Read every page of a list endpoint, up to a hard cap.
   *
   * @param {string} path
   * @param {string | null} key property that holds the list, or null for a bare array
   * @param {number} [maximum]
   * @returns {Promise<any[]>}
   */
  async pages(path, key, maximum = 1000) {
    const items = []
    const separator = path.includes('?') ? '&' : '?'
    for (let page = 1; page <= Math.ceil(maximum / PER_PAGE); page += 1) {
      const data = await this.get(`${path}${separator}per_page=${PER_PAGE}&page=${page}`)
      const batch = key ? data[key] : data
      if (!Array.isArray(batch)) throw new Error(`Unexpected response shape from ${path}`)
      items.push(...batch)
      if (batch.length < PER_PAGE) return items
    }
    throw new Error(`${path} returned more than ${maximum} items.`)
  }

  /**
   * @param {object} status
   * @param {string} status.sha
   * @param {string} status.context
   * @param {'pending' | 'success' | 'failure' | 'error'} status.state
   * @param {string} status.description
   * @param {string} [status.targetUrl]
   */
  postStatus({ sha, context, state, description, targetUrl }) {
    if (!/^[0-9a-f]{40}$/.test(sha)) throw new Error(`Invalid commit SHA: ${sha}`)
    return this.request('POST', `statuses/${sha}`, {
      state,
      context,
      description: description.slice(0, 140),
      ...(targetUrl ? { target_url: targetUrl } : {}),
    })
  }
}
