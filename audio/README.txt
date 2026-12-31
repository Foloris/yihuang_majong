宜黄麻将音频目录（支持 .mp3 / .wav / .ogg / .m4a）

将对应文件名的音频放入本目录并刷新浏览器，即可自动覆盖内置合成音乐 / 音效 / 配音（无需修改代码）：

一、大厅与对局背景音乐
- lobby_bgm.mp3（或 bgm_lobby.mp3 / hall_bgm.mp3 / bgm.mp3）：大厅与等待室背景音乐（循环播放）
- table_bgm.mp3（或 bgm_table.mp3）：对局内可选背景音乐（不放置时进入牌桌自动淡出大厅音乐）

二、打牌与操作音效
- tile_discard.mp3（或 discard.mp3 / dahai.mp3）：打出麻将牌
- tile_draw.mp3（或 draw.mp3）：摸牌
- tile_insert.mp3（或 tile_sort.mp3）：手切插牌 / 理牌
- tile_click.mp3（或 tile_select.mp3）：点选牌面
- call_prompt.mp3（或 prompt.mp3）：出现碰 / 杠 / 胡按钮提醒
- round_start.mp3（或 deal.mp3）：新局开局发牌

当前基础牌声使用 tiles/foley-v1.wav（20 段，切片位置见 js/sound.js 的 tileCues）。
发牌按四张、四张、四张、补一张逐批触发，牌组落稳后再开始下一批。插牌的滑动与落位分开。
自定义 tile_insert 会接管滑动和落位两段。未提供自定义 round_start 时，动画开局只播放分批牌声。

三、副露与胡牌配音（内置四句普通话女声，WAV 格式）
- call_pon.mp3（或 pon.mp3）：碰
- call_kan.mp3（或 kan.mp3 / gang.mp3）：杠（直杠 / 暗杠 / 补杠）
- call_ron.mp3（或 ron.mp3 / hu.mp3）：胡
- call_tsumo.mp3（或 tsumo.mp3 / zimo.mp3）：自摸
- 抢杠共用“胡啦”，烧庄不单独喊牌。

四、快捷语音原音
- cappuccino.mp3（或 lbw.mp3 / quick_5.mp3）：「给阿姨倒一杯卡布奇诺」（卢本伟原音）
- miaowo.mp3（或 lbw2.mp3 / quick_6.mp3）：「十三张牌你能秒我？」（卢本伟原音）
- quick_1.mp3（或 hurry.mp3）：「快点吧，我等的花儿都谢了。」
- quick_2.mp3（或 nice.mp3）：「你的牌打的也忒好了。」
- quick_3.mp3（或 battle.mp3）：「不要走，决战到天亮！」
- quick_4.mp3（或 badhand.mp3）：「这什么牌啊，这么烂。」

说明：雀魂官方默认音频受版权保护未随项目打包；未放置自定义音频文件时，系统会自动播放内置的和风五声大厅音乐、物理合成打牌音效及中文语音配音。
