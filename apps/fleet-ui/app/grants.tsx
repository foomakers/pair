import { DashboardSelect, DataTable } from '@pair/brand'
import { useEffect, useState } from 'react'
import { grants, type Grant } from './fleet'

const endpoint = '/v1/admin/grants'

interface Account {
  githubId: number
  login: string
  grants: Grant[]
}

interface Details {
  users: Account[]
  audit: {
    actor: string
    actorGithubId: number
    target: string
    targetGithubId: number
    op: 'grant' | 'revoke'
    grant: Grant
    at: string
  }[]
}

function accountLabel(login: string, githubId: number) {
  return `@${login} (GitHub ID ${githubId})`
}

async function read<T>(query: string): Promise<T> {
  const response = await fetch(endpoint + query, { cache: 'no-store' })
  if (!response.ok) throw new Error()
  return response.json()
}

export function RepositoryPicker({
  repo,
  select,
}: {
  repo: string
  select: (repo: string) => void
}) {
  const [repos, setRepos] = useState<string[] | null>()
  useEffect(() => {
    read<{ repos: string[] }>('')
      .then(result => setRepos(result.repos))
      .catch(() => setRepos(null))
  }, [])
  if (repos === null) return <p role='alert'>Could not load repositories.</p>
  if (!repos) return <p role='status'>Loading repositories…</p>
  if (!repos.length) return <p>No repositories reported.</p>
  return (
    <DashboardSelect
      label='Repository to manage'
      value={repo}
      options={[
        { label: 'Select a repository to manage', value: '' },
        ...repos.map(value => ({ label: value, value })),
      ]}
      onChange={event => select(event.target.value)}
    />
  )
}

function Audit({ audit, repo }: { audit: Details['audit']; repo: string }) {
  return (
    <section aria-label='Audit history' className='min-w-0 lg:col-span-2'>
      <DataTable
        caption={`Audit history · ${repo}`}
        columns={['When', 'Changed by', 'Action', 'Permission', 'Account'].map(header => ({
          id: header,
          header,
        }))}
        rows={audit.map((event, index) => ({
          id: String(index),
          cells: [
            new Date(event.at).toLocaleString(),
            accountLabel(event.actor, event.actorGithubId),
            event.op === 'grant' ? 'Granted' : 'Revoked',
            event.grant,
            accountLabel(event.target, event.targetGithubId),
          ],
        }))}
        empty='No permission changes yet.'
      />
    </section>
  )
}

export function useGrantDetails(repo: string, revision: number, snapshot: object | undefined) {
  const [result, setResult] = useState<{
    repo: string
    revision: number
    details: Details | null
  }>()
  const [previousRepo, setPreviousRepo] = useState(repo)
  if (repo !== previousRepo) {
    setPreviousRepo(repo)
    setResult(undefined)
  }
  useEffect(() => {
    if (!repo) return
    let current = true
    read<Details>(`?repo=${encodeURIComponent(repo)}`)
      .catch(() => null)
      .then(details => {
        if (current) setResult({ repo, revision, details })
      })
    return () => {
      current = false
    }
  }, [repo, revision, snapshot])
  return result?.repo === repo && result.revision === revision ? result.details : undefined
}

export function GrantEditor({
  repo,
  refresh,
  details,
}: {
  repo: string
  refresh: () => void
  details: Details
}) {
  const [saving, setSaving] = useState(false)
  const [failed, setFailed] = useState(false)

  async function change(githubId: number, grant: Grant, enabled: boolean) {
    setSaving(true)
    setFailed(false)
    try {
      const response = await fetch(endpoint, {
        method: enabled ? 'PUT' : 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ githubId, repo, grant }),
      })
      if (!response.ok) throw new Error()
      refresh()
    } catch {
      setSaving(false)
      setFailed(true)
    }
  }

  return (
    <>
      <section aria-label='Manage permissions' className='min-w-0 lg:col-span-2'>
        <DataTable
          caption={`Manage permissions · ${repo}`}
          columns={['Account', ...grants].map(header => ({
            id: header,
            header: <span className='capitalize'>{header}</span>,
          }))}
          rows={details.users.map(user => ({
            id: String(user.githubId),
            cells: [
              accountLabel(user.login, user.githubId),
              ...grants.map(grant => (
                <input
                  key={grant}
                  type='checkbox'
                  className='h-5 w-5 cursor-pointer accent-pair-blue disabled:cursor-wait dark:accent-pair-teal'
                  aria-label={`${accountLabel(user.login, user.githubId)} ${grant}`}
                  checked={user.grants.includes(grant)}
                  disabled={saving}
                  onChange={event => change(user.githubId, grant, event.target.checked)}
                />
              )),
            ],
          }))}
        />
        {failed && (
          <p role='alert' className='mt-2'>
            Could not save the permission change. Try again.
          </p>
        )}
      </section>
      <Audit repo={repo} audit={details.audit} />
    </>
  )
}
