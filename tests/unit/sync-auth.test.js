import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { formatSyncError, isAuthCallbackUrl } from '../../src/db/sync.js'

describe('formatSyncError', () => {
  it('maps raw permission and auth errors to a friendly sign-in key', () => {
    assert.equal(formatSyncError({ code: 'permission-denied', message: 'Missing or insufficient permissions.' }), 'needSignIn')
    assert.equal(formatSyncError({ message: '42501' }), 'needSignIn')
    assert.equal(formatSyncError({ code: 'not_signed_in', message: 'not_signed_in' }), 'needSignIn')
  })
  it('maps join and editor code mistakes', () => {
    assert.equal(formatSyncError({ message: 'Unknown join code' }), 'unknownJoinCode')
    assert.equal(formatSyncError({ message: 'Unknown editor code' }), 'unknownEditorCode')
    assert.equal(formatSyncError({ message: 'Unknown or expired invite' }), 'inviteInvalid')
  })
  it('maps role permission errors', () => {
    assert.equal(formatSyncError({ message: 'You cannot change your own role' }), 'adminOnly')
    assert.equal(formatSyncError({ message: 'Only a team admin can remove members' }), 'adminOnly')
  })
  it('maps disabled anonymous sign-in and network errors', () => {
    assert.equal(formatSyncError({ code: 'auth/operation-not-allowed', message: 'Anonymous sign-ins are disabled' }), 'anonSignInOff')
    assert.equal(formatSyncError({ code: 'unavailable', message: 'Failed to fetch' }), 'syncNetwork')
  })
  it('never returns raw backend text', () => {
    const key = formatSyncError(new Error('permission-denied: Missing or insufficient permissions'))
    assert.notEqual(key, 'permission-denied: Missing or insufficient permissions')
    assert.equal(key, 'needSignIn')
  })
})

describe('isAuthCallbackUrl', () => {
  it('detects auth callback hashes/queries and ignores normal app routes', () => {
    assert.equal(isAuthCallbackUrl('https://diebeste.github.io/cupc-worship/#access_token=abc&type=magiclink'), true)
    assert.equal(isAuthCallbackUrl('https://diebeste.github.io/cupc-worship/?oobCode=abc&mode=signIn'), true)
    assert.equal(isAuthCallbackUrl('https://diebeste.github.io/cupc-worship/#/settings'), false)
    assert.equal(isAuthCallbackUrl('https://diebeste.github.io/cupc-worship/?code=abc'), true)
  })
})
