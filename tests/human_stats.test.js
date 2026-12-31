'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {createLeaderboard} = require('../leaderboard');

const entries = ['aaa1','aaa2','aaa3','aaa4'].map(clientId => ({clientId,score:0}));
const round = (matchId,roundNumber=0) => ({matchId,roundNumber,deltas:[0,0,0,0]});

test('Only verified four-player rounds count, by seat, even with duplicate names', () => {
  const board = createLeaderboard(null);
  board.recordMatch({matchId:'real', entries});
  board.recordMatch({matchId:'mixed', entries:entries.slice(0,3)});
  const replays = [
    {id:'mixed',rounds:[round('mixed')]},
    {id:'real', rounds:[round('real'),round('real'),round('mixed'),round('real',1)]}
  ];
  assert.deepEqual([...board.playerRounds('aaa3',replays)], [{seat:2,r:round('real')}]);
  assert.deepEqual([...board.playerRounds('other',replays)], []);
});

test('Server records count once without cloud replays and supersede client copies', () => {
  const board = createLeaderboard(null);
  const r = round('verified');
  board.recordMatch({matchId:r.matchId, entries, roundStats:[r]});
  for (const replays of [[], [{id:r.matchId,rounds:[{...r,deltas:[99,0,0,0]}]}]]) {
    assert.deepEqual([...board.playerRounds('aaa1',replays)], [{seat:0,r}]);
  }
});
