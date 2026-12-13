# Browser Scripts

The zero-install surface. Copy a script, paste it into your browser's DevTools
console on x.com, and it runs against the page you already have open, using the
session you are already logged into.

No `npm install`, no API key, no cookie extraction, no server. This is the
fastest way to try XActions, and for one-off cleanup jobs it is often the right
tool rather than a fallback.

---

## How to run one

1. Open the page the script expects (each one names it below). For most, that
   is `https://x.com/YOUR_USERNAME/following`.
2. Open DevTools:
   - **Windows/Linux** — <kbd>F12</kbd> or <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>I</kbd>
   - **macOS** — <kbd>Cmd</kbd>+<kbd>Option</kbd>+<kbd>I</kbd>
3. Click the **Console** tab.
4. Paste the whole script and press <kbd>Enter</kbd>.

The first time you paste into a console, Chrome asks you to type `allow
pasting`. That is a browser safety feature, not something XActions can skip.

## Which script for the page you are on

You do not need to know a script's name. Copy the address of the x.com page
you are looking at (a search, a profile, someone's followers, your Bookmarks)
and paste it into [xactions.app/ask](https://xactions.app/ask), the search box
on [xactions.app/scripts](https://xactions.app/scripts), or the terminal:

```bash
xactions ask "https://x.com/search?q=from%3Anichxbt%20mcp&f=live"
```

It lists the scripts that run on that kind of page, the recommended one first,
and marks every script that likes, follows, deletes or posts with **Changes
your account**. Ask for a copy ("save", "export", "download") and those are
left out entirely.

To save the posts on any timeline (search, profile, list, Likes, Bookmarks,
Home), the usual answer is the
[Scraper Toolbox](https://xactions.app/scripts/scraper-toolbox)
(`scripts/twitter/scraper-toolbox.js`). It reads the data X itself loads, so
long posts come out in full rather than cut at "Show more", counts are exact,
and image and video URLs are included. On a search, use the **Latest** tab
(`&f=live` in the address): **Top** shows only a selection.

Some tools exist as their own file in more than one folder (`browser/`,
`scripts/`, `scripts/twitter/`, `src/automation/`). Each copy is kept; Ask
links one and lists the others beside it.

> **Read what you paste.** These scripts act as you, on your account. Every one
> in this repo is short enough to read end to end before you run it, and that is
> deliberate. Never paste a console script from anywhere without reading it.

---

## Install as a userscript

Pasting has to be repeated every session. A userscript manager keeps the script
for you instead: install once, and it waits in the manager's menu on x.com.

1. Install [Tampermonkey](https://www.tampermonkey.net/) or
   [Violentmonkey](https://violentmonkey.github.io/) in your browser.
2. Click a script's install link in the [list below](#install-links), or install
   [all tools in one userscript](https://github.com/nirholas/XActions/releases/latest/download/xactions.user.js).
   The manager shows the source and asks you to confirm.
3. Open x.com, click the manager's toolbar icon, and pick the script from its
   menu.

What to expect:

- **Nothing runs on page load.** A script runs only when you pick
  **Run** from the menu. Each run is a fresh start, exactly as if you had pasted
  it.
- **A script that acts on your account asks first**, and the question says
  whether dry run is on or off (or that the script has no dry run).
- **Wrong page?** The menu entry says so, for example
  `Run Unfollow Non-Followers (wrong page: open x.com/*/following)`, and the
  dialog before the run repeats it. x.com changes pages without reloading, and
  the menu follows along.
- **Settings without editing the file.** **Settings** opens a form built from
  the script's own `CONFIG` block: checkboxes for on/off options, one line per
  item for lists such as `whitelist`, JSON for nested options. Only the values
  you change are stored, in the manager's storage, so a later release that
  improves a default still reaches you. **Reset to defaults** clears them.
  Settings apply from the next run.
- **Updates.** Each file's `@updateURL` points at the latest GitHub release, so
  the manager picks up a new version when one ships. Scripts that need
  `src/automation/core.js` carry it inside, so there is nothing to paste first.
- **Progress is in the console.** The scripts log as they always have: open
  DevTools (<kbd>F12</kbd>) and the **Console** tab to follow a run. Scripts
  that publish console commands (`XActions.pause()` and the like) put them on
  the page, so they work from the console as before.

The all-tools userscript registers a single menu entry that opens a picker:
every tool grouped by category, with a filter, a wrong-page note on each, and
**Run** and **Settings** buttons.

### Building them yourself

```bash
npm run build:userscripts     # dist/userscripts/<id>.user.js and xactions.user.js
```

The build reads [`browser/index.json`](../browser/index.json), wraps each script
without changing it beyond the settings hook, inlines `core.js` where a script
needs it, and runs `node --check` on every file. Drag a built file onto the
manager's dashboard to install it locally. The files are attached to every
GitHub release by `.github/workflows/release.yml`; they are not committed.

### Install links

<!-- AUTOGEN:USERSCRIPTS start -->

_129 userscripts plus one with every tool. Generated by `npm run build:userscripts` from [`browser/index.json`](../browser/index.json)._

**Everything in one install:** [XActions: all tools](https://github.com/nirholas/XActions/releases/latest/download/xactions.user.js)

#### Block, mute and report

| Install | What it does | Run it on | Acts on your account |
|---|---|---|---|
| [Block Bot Accounts](https://github.com/nirholas/XActions/releases/latest/download/blockBots.user.js) | Detects & blocks likely bot accounts based on heuristics. | `x.com (any page)` | yes, dry run on by default |
| [Block List Manager](https://github.com/nirholas/XActions/releases/latest/download/blockListManager.user.js) | Block list import/export/sharing for X/Twitter. | `x.com (any page)` | yes, no dry run |
| [Manage Muted Words](https://github.com/nirholas/XActions/releases/latest/download/manageMutedWords.user.js) | Bulk-add or manage muted words for filtering your timeline. | `x.com/settings/muted_keywords` | yes, dry run on by default |
| [Mass Block Users](https://github.com/nirholas/XActions/releases/latest/download/massBlock.user.js) | Block multiple accounts by username list. Also supports "block from timeline" mode: blocks every visible user on the current page (great for blocking spam replies). Dry-run, rate-limit detection, full result log with export. | `x.com (any page)` | yes, dry run on by default |
| [Mass Unblock Users](https://github.com/nirholas/XActions/releases/latest/download/massUnblock.user.js) | Unblock all or selected users from your blocked list. Supports whitelist (keep-blocked), rate-limit detection, pause/resume, progress tracking, export. | `x.com/settings/blocked/all` | yes, dry run off by default |
| [Mass Unmute Users](https://github.com/nirholas/XActions/releases/latest/download/massUnmute.user.js) | Unmute all or selected users from your muted list. Supports keep-muted filter, rate-limit detection, pause/resume, progress tracking, and export. | `x.com/settings/muted/all` | yes, dry run off by default |
| [Mute Users by Keywords](https://github.com/nirholas/XActions/releases/latest/download/muteByKeywords.user.js) | Mutes users whose posts contain specified keywords. | `x.com (any page)` | yes, no dry run |
| [Report Spam Accounts](https://github.com/nirholas/XActions/releases/latest/download/reportSpam.user.js) | Report multiple spam/bot accounts at once. | `x.com (any page)` | yes, dry run on by default |

#### Unfollow and clean up

| Install | What it does | Run it on | Acts on your account |
|---|---|---|---|
| [Bulk Delete Tweets](https://github.com/nirholas/XActions/releases/latest/download/bulkDeleteTweets.user.js) | Delete your tweets by age, keyword, or engagement threshold. The #1 most-requested Twitter automation feature. | `x.com/*` | yes, dry run off by default |
| [Clear All Bookmarks](https://github.com/nirholas/XActions/releases/latest/download/clearAllBookmarks.user.js) | Remove all bookmarked posts. Tries the built-in "Clear All" button first, then falls back to individual removal. Supports keyword keep-filters, rate-limit detection, pause/resume, full export. | `x.com/i/bookmarks` | yes, dry run off by default |
| [Clear All Reposts (Unretweet All)](https://github.com/nirholas/XActions/releases/latest/download/clearAllReposts.user.js) | Remove all reposts/retweets from your profile. Supports filters (keyword, date range), rate-limit detection, pause/resume/abort, and full export. | `x.com/*` | yes, dry run off by default |
| [Don't Unfollow Active Users](https://github.com/nirholas/XActions/releases/latest/download/protectActiveUsers.user.js) | Protect users who have engaged with your content from being unfollowed. | `x.com (any page)` | no |
| [Leave All Communities](https://github.com/nirholas/XActions/releases/latest/download/leaveAllCommunities.user.js) | Leave all X Communities you've joined. Navigates into each community, clicks "Leave", and returns. Supports whitelist, rate-limit detection, pause/resume, and persistence across page reloads. | `x.com/*/communities` | yes, dry run off by default |
| [Remove Followers (Soft-Block)](https://github.com/nirholas/XActions/releases/latest/download/removeFollowers.user.js) | Remove specific or all followers using the soft-block technique (block → unblock). Includes smart filtering: remove bots, low-quality, or inactive followers based on heuristics. | `x.com/*/followers` | yes, dry run on by default |
| [Smart Unfollow (Time-Based)](https://github.com/nirholas/XActions/releases/latest/download/smartUnfollow.user.js) | Unfollows users who didn't follow you back within X days. | `x.com/*/following` | yes, dry run off by default |
| [Unfollow Everyone](https://github.com/nirholas/XActions/releases/latest/download/unfollowEveryone.user.js) | Unfollow every account you follow on X/Twitter. | `x.com/*/following` | yes, dry run off by default |
| [Unfollow Non-Followers](https://github.com/nirholas/XActions/releases/latest/download/unfollowback.user.js) | Unfollow accounts that do NOT follow you back. Detects "Follows you" badge per user cell and only unfollows those missing it. Whitelist protection, dry-run, rate-limit detection, pause/resume, full export of unfollowed list. | `x.com/*/following` | yes, dry run off by default |
| [Unfollow Non-Followers with Full Log](https://github.com/nirholas/XActions/releases/latest/download/unfollowWDFBLog.user.js) | Unfollow accounts that don't follow back, with comprehensive logging: username, display name, follower count, bio, timestamp. Downloads both JSON and CSV. Designed for auditing who you unfollowed and why. | `x.com/*/following` | yes, dry run on by default |
| [Unlike All Posts](https://github.com/nirholas/XActions/releases/latest/download/unlikeAllPosts.user.js) | Unlike every post in your Likes tab. Supports keyword filters, date-based filters, max cap, rate-limit detection, pause/resume, and exports a log of unliked posts. | `x.com/*/likes` | yes, dry run off by default |

#### Followers and audience

| Install | What it does | Run it on | Acts on your account |
|---|---|---|---|
| [Audience Demographics Analyzer](https://github.com/nirholas/XActions/releases/latest/download/audienceDemographics.user.js) | Analyze your followers' demographics by scraping visible profile data: bio keywords, locations, account age, verified status, engagement level, and content niches. Builds a comprehensive audience profile without API access. | `x.com/*/followers` | no |
| [Audience Overlap Analyzer](https://github.com/nirholas/XActions/releases/latest/download/audienceOverlap.user.js) | Compare the follower lists of two X/Twitter accounts to find shared followers, unique-to-each audiences, and overlap percentage. Useful for identifying collaboration opportunities, competitor analysis, and audience expansion targets. | `x.com/*/followers` | no |
| [Audit Followers](https://github.com/nirholas/XActions/releases/latest/download/auditFollowers.user.js) | Analyze your followers: find fakes, bots, inactive accounts. | `x.com/*/followers` | no |
| [Continuous Monitor](https://github.com/nirholas/XActions/releases/latest/download/continuousMonitor.user.js) | Auto-refresh monitoring for followers/following changes. | `x.com/*/followers` | no |
| [Detect Unfollowers](https://github.com/nirholas/XActions/releases/latest/download/detectUnfollowers.user.js) | Find out who unfollowed you on X (Twitter). | `x.com/*/followers` | no |
| [Follow Ratio Manager](https://github.com/nirholas/XActions/releases/latest/download/followRatioManager.user.js) | Monitor and manage your follow/following ratio. Scrapes follower and following counts, calculates your ratio, tracks it over time in localStorage, identifies who to unfollow to improve your ratio, and provides actionable recommendations. | `x.com/*` | no |
| [Follower Growth Tracker](https://github.com/nirholas/XActions/releases/latest/download/followerGrowthTracker.user.js) | Track follower count over time, detect growth/loss trends, and calculate velocity. Stores snapshots in localStorage for long-term historical analysis. | `x.com (any page)` | no |
| [Follower Tools](https://github.com/nirholas/XActions/releases/latest/download/followerTools.user.js) | Advanced follower tools for X/Twitter. | `x.com (any page)` | yes, no dry run |
| [Monitor Account](https://github.com/nirholas/XActions/releases/latest/download/monitorAccount.user.js) | Track follows/unfollows on ANY public X (Twitter) account. | `x.com/*/followers` | no |
| [New Followers Alert](https://github.com/nirholas/XActions/releases/latest/download/newFollowersAlert.user.js) | Get notified when you gain new followers. | `x.com/*/followers` | no |
| [Welcome New Followers](https://github.com/nirholas/XActions/releases/latest/download/welcomeNewFollowers.user.js) | Automatically send DM welcome messages to new followers. Monitors the followers list, detects new ones via localStorage diff, and sends a personalized greeting. Rate-limited to avoid spam. | `x.com/*/followers` | yes, dry run on by default |

#### Analytics

| Install | What it does | Run it on | Acts on your account |
|---|---|---|---|
| [Account Health Monitor](https://github.com/nirholas/XActions/releases/latest/download/accountHealthMonitor.user.js) | Comprehensive health check for your X/Twitter account. Generates a composite health score (0-100) across engagement, growth, content quality, and risk factors. | `x.com/*` | no |
| [Best Time to Post](https://github.com/nirholas/XActions/releases/latest/download/bestTimeToPost.user.js) | Analyze your posting history to find optimal posting times. | `x.com/*` | no |
| [Competitor Analysis](https://github.com/nirholas/XActions/releases/latest/download/competitorAnalysis.user.js) | Compare engagement, follower counts, and posting patterns of multiple accounts. | `x.com (any page)` | no |
| [Engagement Analytics](https://github.com/nirholas/XActions/releases/latest/download/engagementAnalytics.user.js) | Analyze engagement metrics across your recent posts. | `x.com/*` | no |
| [Engagement Leaderboard](https://github.com/nirholas/XActions/releases/latest/download/engagementLeaderboard.user.js) | Analyze who engages with your tweets the most. Scrapes your recent tweets to build a leaderboard of top repliers, likers, and retweeters. Exports a VIP list for relationship building. Identifies superfans, dormant followers, and engagement tiers. | `x.com/*` | no |
| [Hashtag Analytics](https://github.com/nirholas/XActions/releases/latest/download/hashtagAnalytics.user.js) | Analyze performance and trends for specific hashtags. | `x.com/search` | no |
| [Keyword Monitor & Alerts](https://github.com/nirholas/XActions/releases/latest/download/keywordMonitor.user.js) | Monitor any X/Twitter search for keyword mentions in real-time. Scrapes search results, detects new tweets matching your keywords, tracks mention frequency, identifies top mentioners, and persists history in localStorage. Supports auto-refresh intervals and engagement threshold filters. | `x.com/search` | no |
| [Shadowban Checker](https://github.com/nirholas/XActions/releases/latest/download/shadowbanChecker.user.js) | Check if your X/Twitter account is shadowbanned. Tests: search ban, ghost ban, reply deboosting, suggestion ban, and media visibility. | `x.com (any page)` | no |
| [Trending Topic Monitor](https://github.com/nirholas/XActions/releases/latest/download/trendingTopicMonitor.user.js) | Scrape and monitor X/Twitter trending topics in real-time. Tracks trend velocity (rising/falling), categorizes by niche, detects opportunities, persists history in localStorage for comparison, and alerts on trends matching your keywords. | `x.com/explore/tabs/trending` | no |
| [Tweet A/B Tester](https://github.com/nirholas/XActions/releases/latest/download/tweetABTester.user.js) | A/B test tweet performance. Post two variations of a tweet, track their engagement over time, and determine a statistical winner. Persists test data in localStorage. Supports multiple concurrent tests with unique IDs. | `x.com (any page)` | no |
| [Tweet Performance Comparator](https://github.com/nirholas/XActions/releases/latest/download/tweetPerformance.user.js) | Compare the performance of your recent tweets side by side. Ranks by engagement rate, identifies patterns in your best/worst posts, analyzes optimal posting characteristics (length, media, hashtags, time of day). | `x.com/*` | no |
| [Tweet Schedule Optimizer](https://github.com/nirholas/XActions/releases/latest/download/tweetScheduleOptimizer.user.js) | Analyzes your historical tweet performance by time of day and day of week, then generates a personalized optimal posting schedule. Uses weighted scoring across engagement rate, reply ratio, and retweet ratio to surface the best time slots for maximum reach. | `x.com/*` | no |
| [Tweet Sentiment Analyzer](https://github.com/nirholas/XActions/releases/latest/download/sentimentAnalyzer.user.js) | Analyze the sentiment of your recent tweets, mentions, or any visible timeline. Categorizes posts as positive/negative/neutral using a battle-tested lexicon-based approach. Shows trends, toxicity flags, and emotional distribution. | `x.com (any page)` | no |
| [View Analytics (Premium)](https://github.com/nirholas/XActions/releases/latest/download/viewAnalytics.user.js) | Navigate to analytics dashboard, scrape impressions/engagements/followers, and export data. | `x.com (any page)` | no |
| [Viral Tweet Detector](https://github.com/nirholas/XActions/releases/latest/download/viralTweetDetector.user.js) | Scan any timeline and identify tweets going viral in real-time. Calculates velocity (engagement/hour) and flags tweets with abnormally high engagement relative to the author's follower count. | `x.com (any page)` | no |

#### Messages

| Install | What it does | Run it on | Acts on your account |
|---|---|---|---|
| [Advanced DM](https://github.com/nirholas/XActions/releases/latest/download/advancedDM.user.js) | Advanced Direct Message features for X/Twitter. | `x.com/messages` | yes, no dry run |
| [DM Audio & Video Calls](https://github.com/nirholas/XActions/releases/latest/download/dmCalls.user.js) | Navigate to a DM conversation and initiate audio or video calls on X/Twitter. | `x.com/messages` | yes, dry run on by default |
| [Encrypted Direct Messages](https://github.com/nirholas/XActions/releases/latest/download/encryptedDM.user.js) | Enable encrypted DM mode, send encrypted messages, and check encryption status on X/Twitter. | `x.com (any page)` | yes, dry run on by default |
| [Group Direct Messages](https://github.com/nirholas/XActions/releases/latest/download/groupDM.user.js) | Create group DM conversations and send messages to multiple users at once on X/Twitter. | `x.com/messages` | yes, dry run on by default |
| [Send Direct Messages](https://github.com/nirholas/XActions/releases/latest/download/sendDirectMessage.user.js) | Send personalized DMs to a list of users. | `x.com/messages` | yes, dry run on by default |

#### Communities and Spaces

| Install | What it does | Run it on | Acts on your account |
|---|---|---|---|
| [Advanced Spaces](https://github.com/nirholas/XActions/releases/latest/download/advancedSpaces.user.js) | Advanced Spaces features for X/Twitter. | `x.com (any page)` | yes, no dry run |
| [Community Manager](https://github.com/nirholas/XActions/releases/latest/download/communityManager.user.js) | Community management for X/Twitter. | `x.com (any page)` | yes, no dry run |
| [Community Notes](https://github.com/nirholas/XActions/releases/latest/download/communityNotes.user.js) | View and contribute to Community Notes on posts, rate existing notes, and browse noted tweets. | `x.com (any page)` | yes, dry run on by default |
| [Create Communities](https://github.com/nirholas/XActions/releases/latest/download/createCommunity.user.js) | Create a new X Community with name, description, rules, and initial settings. | `x.com/communities` | yes, dry run on by default |
| [Host / Start a Space](https://github.com/nirholas/XActions/releases/latest/download/hostSpace.user.js) | Start a new X Space with title, topic, and optional recording and scheduling configuration. | `x.com/home` | yes, dry run on by default |
| [Join a Space](https://github.com/nirholas/XActions/releases/latest/download/joinSpace.user.js) | Find and join live X Spaces by topic, keyword, or specific host username. | `x.com/search` | yes, dry run on by default |
| [Join Communities](https://github.com/nirholas/XActions/releases/latest/download/joinCommunities.user.js) | Discover and join X communities based on keywords. | `x.com/i/communities/suggested` | yes, dry run on by default |
| [Manage Communities](https://github.com/nirholas/XActions/releases/latest/download/manageCommunity.user.js) | Manage X Community members, roles, settings, pin posts, and update rules. | `x.com/i/communities/*` | yes, dry run on by default |
| [Scrape Spaces (Audio/Video Broadcasts)](https://github.com/nirholas/XActions/releases/latest/download/scrapeSpaces.user.js) | Find and collect metadata about X Spaces. | `x.com (any page)` | no |

#### Follow and grow

| Install | What it does | Run it on | Acts on your account |
|---|---|---|---|
| [Algorithm Builder](https://github.com/nirholas/XActions/releases/latest/download/algorithmBuilder.user.js) | 24/7 automation that builds up your X algorithm around specific topics/niches. | `x.com (any page)` | yes, no dry run |
| [Algorithm Trainer](https://github.com/nirholas/XActions/releases/latest/download/algorithmTrainer.user.js) | Trains your X/Twitter algorithm by simulating natural browsing behavior. | `x.com (any page)` | yes, no dry run |
| [Follow & Manage Lists](https://github.com/nirholas/XActions/releases/latest/download/followList.user.js) | Follow/unfollow X Lists, pin lists to your timeline, and browse list feeds. | `x.com (any page)` | yes, dry run on by default |
| [Follow Accounts](https://github.com/nirholas/XActions/releases/latest/download/followAccount.user.js) | Follow a list of specific usernames, navigating to each profile. | `x.com (any page)` | yes, no dry run |
| [Follow Followers/Following of Target Users](https://github.com/nirholas/XActions/releases/latest/download/followTargetUsers.user.js) | Follow the followers or following of any target account. | `x.com (any page)` | yes, no dry run |
| [Follow Likers & Commenters](https://github.com/nirholas/XActions/releases/latest/download/followEngagers.user.js) | Find users who engage with specific posts and follow them. | `x.com (any page)` | yes, no dry run |
| [Growth Automation Suite](https://github.com/nirholas/XActions/releases/latest/download/growthSuite.user.js) | All-in-one growth automation combining:. | `x.com (any page)` | yes, no dry run |
| [Keyword Search & Follow](https://github.com/nirholas/XActions/releases/latest/download/keywordFollow.user.js) | Keyword Search & Follow. | `x.com/search` | yes, no dry run |

#### Engagement

| Install | What it does | Run it on | Acts on your account |
|---|---|---|---|
| [Auto Commenter](https://github.com/nirholas/XActions/releases/latest/download/autoCommenter.user.js) | Monitors a user's profile for new posts and auto-comments. | `x.com/*` | yes, no dry run |
| [Auto Repost (Retweet)](https://github.com/nirholas/XActions/releases/latest/download/autoRepost.user.js) | Automatically repost tweets matching keywords or from specific users. | `x.com/home` | yes, no dry run |
| [Auto-Plug Replies](https://github.com/nirholas/XActions/releases/latest/download/autoPlugReplies.user.js) | Automatically reply to your own tweets that go viral with a "plug" (link, CTA, product pitch). Monitors your recent tweets for engagement spikes, and when a tweet exceeds a threshold, posts a follow-up reply to capitalize on the visibility. | `x.com/*` | yes, dry run on by default |
| [Auto-Reply / Auto-Respond](https://github.com/nirholas/XActions/releases/latest/download/autoReply.user.js) | Automatically reply to tweets matching filters. Monitors timeline/search and posts contextual replies. | `x.com (any page)` | yes, dry run on by default |
| [Customer Service Bot](https://github.com/nirholas/XActions/releases/latest/download/customerService.user.js) | Automate customer service responses on X for business accounts. | `x.com (any page)` | yes, no dry run |
| [Engagement Booster](https://github.com/nirholas/XActions/releases/latest/download/engagementBooster.user.js) | Systematically engage with tweets from target accounts to boost mutual engagement. Features a floating control panel, smart engagement scoring, retweet & bookmark support, drip scheduling, undo rollback, persistent session history, and speed presets. Works standalone or with core.js. | `x.com (any page)` | yes, dry run on by default |
| [Like Posts](https://github.com/nirholas/XActions/releases/latest/download/likePost.user.js) | Like specific posts by URL or like visible posts matching keywords. | `x.com (any page)` | yes, no dry run |
| [Mention Users in Posts](https://github.com/nirholas/XActions/releases/latest/download/mentionUsers.user.js) | Compose a post mentioning multiple users with auto @mentions. | `x.com (any page)` | yes, no dry run |
| [Post Interactions](https://github.com/nirholas/XActions/releases/latest/download/postInteractions.user.js) | Post interaction tools for X/Twitter. | `x.com (any page)` | yes, no dry run |
| [Quote Tweet Automation](https://github.com/nirholas/XActions/releases/latest/download/quoteTweetAutomation.user.js) | Auto-retweet with quote using customizable templates. Scrape tweets from a timeline/search and quote-RT them with personalized commentary. Supports keyword targeting, skip filters, template rotation, and human-like delays. | `x.com (any page)` | yes, dry run on by default |
| [Repost (Retweet) Posts](https://github.com/nirholas/XActions/releases/latest/download/repostPost.user.js) | Repost specific posts by URL or bulk repost from search/timeline. | `x.com (any page)` | yes, no dry run |
| [Timeline Auto-Liker](https://github.com/nirholas/XActions/releases/latest/download/autoLiker.user.js) | Timeline Auto-Liker. | `x.com (any page)` | yes, no dry run |

#### Posting and content

| Install | What it does | Run it on | Acts on your account |
|---|---|---|---|
| [Content Calendar & Tweet Scheduler](https://github.com/nirholas/XActions/releases/latest/download/contentCalendar.user.js) | Plan and visualize your posting schedule. Tracks tweet frequency by day/hour, identifies posting gaps, suggests optimal posting times based on historical engagement, and manages a localStorage- persisted content queue. | `x.com/*` | no |
| [Content Repurposer](https://github.com/nirholas/XActions/releases/latest/download/contentRepurposer.user.js) | Transform existing tweets into new content formats. Convert single tweets → threads, threads → single tweets, long tweets → tweet storms, tweets → blog outlines, tweets → quote-tweet templates. Maximize content ROI by repurposing your top-performing posts. | `x.com (any page)` | no |
| [Create Poll](https://github.com/nirholas/XActions/releases/latest/download/createPoll.user.js) | Create a poll tweet programmatically. | `x.com (any page)` | yes, dry run on by default |
| [Edit Post & Undo Post](https://github.com/nirholas/XActions/releases/latest/download/editPost.user.js) | Edit an existing post or undo a recently posted tweet (Premium feature, 30s window). | `x.com (any page)` | yes, no dry run |
| [Media Studio](https://github.com/nirholas/XActions/releases/latest/download/mediaStudio.user.js) | Media Studio automation for X/Twitter. | `studio.x.com (any page)` | yes, no dry run |
| [Pin Tweet Manager](https://github.com/nirholas/XActions/releases/latest/download/pinTweetManager.user.js) | Pin/unpin tweets, auto-rotate pinned content, and pin your best-performing tweet. | `x.com/*` | yes, dry run off by default |
| [Post Advanced](https://github.com/nirholas/XActions/releases/latest/download/postAdvanced.user.js) | Advanced post features for X/Twitter. | `x.com (any page)` | yes, no dry run |
| [Post Thread](https://github.com/nirholas/XActions/releases/latest/download/postThread.user.js) | Compose and post a thread of connected tweets. | `x.com (any page)` | yes, dry run on by default |
| [Schedule Posts](https://github.com/nirholas/XActions/releases/latest/download/schedulePosts.user.js) | Queue multiple posts to be published at specified times. | `x.com (any page)` | yes, no dry run |
| [Text Formatting Helper for X](https://github.com/nirholas/XActions/releases/latest/download/textFormatting.user.js) | Format text with bold, italic, strikethrough, monospace using Unicode characters. | `x.com (any page)` | no |
| [Thread Composer & Publisher](https://github.com/nirholas/XActions/releases/latest/download/threadComposer.user.js) | Compose and publish Twitter/X threads from the browser console. Manages multi-tweet threads with character counting, auto-numbering, preview mode, draft persistence (localStorage), and sequential posting with human-like delays. | `x.com (any page)` | yes, dry run on by default |
| [Video Captions Uploader](https://github.com/nirholas/XActions/releases/latest/download/videoCaptions.user.js) | Add captions/subtitles to a video when composing a tweet. | `x.com (any page)` | yes, no dry run |

#### Scrape and export

| Install | What it does | Run it on | Acts on your account |
|---|---|---|---|
| [Backup Account Data](https://github.com/nirholas/XActions/releases/latest/download/backupAccount.user.js) | Scrape and download your profile, tweets, likes, bookmarks, following/followers. | `x.com/*` | no |
| [Download Account Data](https://github.com/nirholas/XActions/releases/latest/download/downloadAccountData.user.js) | Trigger Twitter's built-in data download and monitor progress. | `x.com/settings/download_your_data` | no |
| [Link Scraper](https://github.com/nirholas/XActions/releases/latest/download/linkScraper.user.js) | Extracts all links shared by a specific user. | `x.com/*` | no |
| [QR Code Profile Sharing](https://github.com/nirholas/XActions/releases/latest/download/qrCodeSharing.user.js) | Generate a shareable QR code for any X profile. | `x.com (any page)` | no |
| [Share & Embed Posts](https://github.com/nirholas/XActions/releases/latest/download/shareEmbed.user.js) | Copy post links, get embed codes, or bulk copy links from timeline. | `x.com (any page)` | no |
| [Timeline Scraper](https://github.com/nirholas/XActions/releases/latest/download/timelineScraper.user.js) | Timeline scraping tools for X/Twitter. | `x.com/home` | yes, no dry run |
| [Timeline Viewer](https://github.com/nirholas/XActions/releases/latest/download/timelineViewer.user.js) | Switch between For You / Following timelines, auto-scroll and collect posts, and export data. | `x.com/home` | yes, no dry run |
| [Video Downloader Browser](https://github.com/nirholas/XActions/releases/latest/download/videoDownloaderBrowser.user.js) | Download videos from X/Twitter posts in browser. | `x.com (any page)` | no |

#### Lists, bookmarks and search

| Install | What it does | Run it on | Acts on your account |
|---|---|---|---|
| [Advanced Lists](https://github.com/nirholas/XActions/releases/latest/download/advancedLists.user.js) | Advanced list management for X/Twitter. | `x.com (any page)` | yes, no dry run |
| [Bookmark Organizer](https://github.com/nirholas/XActions/releases/latest/download/bookmarkOrganizer.user.js) | Organize bookmarks into folders (Premium feature). | `x.com/i/bookmarks` | no |
| [Manage Lists](https://github.com/nirholas/XActions/releases/latest/download/listManager.user.js) | Create, manage, and populate X lists programmatically. | `x.com (any page)` | no |
| [Save Searches](https://github.com/nirholas/XActions/releases/latest/download/saveSearch.user.js) | Save the current search query, list saved searches, and manage your saved search collection on X/Twitter. | `x.com/search` | yes, dry run on by default |
| [Saved Search Manager](https://github.com/nirholas/XActions/releases/latest/download/savedSearchManager.user.js) | Saved search and discovery tools for X/Twitter. | `x.com (any page)` | yes, no dry run |
| [Topic Manager](https://github.com/nirholas/XActions/releases/latest/download/topicManager.user.js) | Browse, follow, and unfollow X Topics. Manage your followed topics list and discover new ones. | `x.com/i/topics` | yes, dry run on by default |

#### Automation toolkit

| Install | What it does | Run it on | Acts on your account |
|---|---|---|---|
| [Actions](https://github.com/nirholas/XActions/releases/latest/download/actions.user.js) | XActions Actions Library - Complete X/Twitter Actions. | `x.com (any page)` | yes, no dry run |
| [Control Panel](https://github.com/nirholas/XActions/releases/latest/download/controlPanel.user.js) | XActions Control Panel: Floating UI for Browser Automations. | `x.com (any page)` | yes, no dry run |
| [Multi-Account Manager](https://github.com/nirholas/XActions/releases/latest/download/multiAccount.user.js) | Manages multiple X accounts for automation. | `x.com (any page)` | yes, no dry run |
| [Quota Supervisor](https://github.com/nirholas/XActions/releases/latest/download/quotaSupervisor.user.js) | Sophisticated rate limiting and action management to protect your account. | `x.com (any page)` | no |
| [Session Logger & Analytics](https://github.com/nirholas/XActions/releases/latest/download/sessionLogger.user.js) | Track all automation actions and generate reports. | `x.com (any page)` | no |

#### Account, settings and Premium

| Install | What it does | Run it on | Acts on your account |
|---|---|---|---|
| [Account Misc](https://github.com/nirholas/XActions/releases/latest/download/accountMisc.user.js) | Miscellaneous account tools for X/Twitter. | `x.com (any page)` | no |
| [Ad Campaign Manager](https://github.com/nirholas/XActions/releases/latest/download/adCampaignManager.user.js) | Ad campaign management for X/Twitter. | `ads.x.com (any page)` | yes, no dry run |
| [Advanced Creator](https://github.com/nirholas/XActions/releases/latest/download/advancedCreator.user.js) | Advanced creator monetization for X/Twitter. | `x.com (any page)` | yes, no dry run |
| [Advanced Grok](https://github.com/nirholas/XActions/releases/latest/download/advancedGrok.user.js) | Advanced Grok AI features for X/Twitter. | `x.com (any page)` | yes, no dry run |
| [Advanced Notifications](https://github.com/nirholas/XActions/releases/latest/download/advancedNotifications.user.js) | Advanced notification management for X/Twitter. | `x.com (any page)` | yes, no dry run |
| [Advanced Premium](https://github.com/nirholas/XActions/releases/latest/download/advancedPremium.user.js) | Advanced Premium features for X/Twitter. | `x.com (any page)` | yes, no dry run |
| [Advanced Profile](https://github.com/nirholas/XActions/releases/latest/download/advancedProfile.user.js) | Advanced profile management for X/Twitter. | `x.com (any page)` | yes, no dry run |
| [Advanced Settings](https://github.com/nirholas/XActions/releases/latest/download/advancedSettings.user.js) | Advanced settings and privacy management for X/Twitter. | `x.com (any page)` | yes, no dry run |
| [Business Ads & Campaigns](https://github.com/nirholas/XActions/releases/latest/download/adsManager.user.js) | Navigate to ads dashboard, create campaigns, boost posts, and view campaign analytics. | `x.com (any page)` | no |
| [Creator Subscriptions & Revenue Sharing](https://github.com/nirholas/XActions/releases/latest/download/creatorSubscriptions.user.js) | Setup creator subscriptions, configure tiers, view subscriber analytics, and enroll in revenue sharing. | `x.com (any page)` | no |
| [Delegate Access](https://github.com/nirholas/XActions/releases/latest/download/delegateAccess.user.js) | Manage delegate access for your account: add/remove delegates and configure permissions. | `x.com (any page)` | yes, no dry run |
| [ID Verification](https://github.com/nirholas/XActions/releases/latest/download/idVerification.user.js) | ID Verification management for X/Twitter. | `x.com (any page)` | yes, no dry run |
| [Premium Gifting](https://github.com/nirholas/XActions/releases/latest/download/premiumGifting.user.js) | Gift an X Premium subscription to another user from their profile. | `x.com/*` | yes, no dry run |
| [Subscribe to X Premium](https://github.com/nirholas/XActions/releases/latest/download/subscribePremium.user.js) | Navigate to Premium subscription page, compare tiers, check status, and guide through signup. | `x.com (any page)` | no |
| [Update Profile](https://github.com/nirholas/XActions/releases/latest/download/updateProfile.user.js) | Programmatically update your bio, display name, location, website. | `x.com (any page)` | no |
| [Upload Contacts](https://github.com/nirholas/XActions/releases/latest/download/uploadContacts.user.js) | Navigate to the contact upload page on X/Twitter and trigger the contact sync / upload flow. | `x.com (any page)` | yes, dry run on by default |
| [Verified-Only Replies](https://github.com/nirholas/XActions/releases/latest/download/verifiedOnly.user.js) | Toggle "only verified users can reply" on your posts and check verification status. | `x.com (any page)` | yes, no dry run |
| [X Pro (TweetDeck)](https://github.com/nirholas/XActions/releases/latest/download/xPro.user.js) | Navigate to X Pro / TweetDeck, setup monitoring columns, and multi-column view helpers. | `x.com (any page)` | yes, no dry run |
| [X Pro Manager](https://github.com/nirholas/XActions/releases/latest/download/xProManager.user.js) | X Pro (TweetDeck) automation for X/Twitter. | `pro.x.com (any page)` | yes, no dry run |

<!-- AUTOGEN:USERSCRIPTS end -->

---

## Start in dry-run

Every destructive script ships with `dryRun: true` at the top of its `CONFIG`
block. In that mode it walks the page, logs exactly what it *would* do, and
changes nothing:

```js
const CONFIG = {
  maxUnfollows: Infinity,   // Cap total unfollows (set to e.g. 50 for testing)
  whitelist: [],            // Usernames to never unfollow (without @)
  dryRun: true,             // Preview without acting — SET FALSE TO RUN
  delay: 2000,              // ms between unfollows
  scrollDelay: 2000,        // ms to wait after scroll
  maxEmptyScrolls: 6,       // Give up after N scrolls with no new users
  exportOnComplete: true,   // Auto-download JSON results
};
```

Run it once as-is, read the output, then set `dryRun: false` and run it again.
Skipping this step is how people unfollow accounts they meant to keep.

### The settings worth changing

| Setting | Why you would change it |
|---------|-------------------------|
| `dryRun` | `true` to preview, `false` to act. Always preview first. |
| `whitelist` | Usernames to never touch. Add friends, clients, and your alt account before a bulk run. |
| `maxUnfollows` | Cap the run. Start at `50` to see how X reacts to your account before letting it loose. |
| `delay` | Milliseconds between actions. Lower is faster and likelier to hit a rate limit. See below. |
| `exportOnComplete` | Downloads a JSON record of everything the script did. Keep this on. |

---

## Rate limits, and not getting locked out

X does not publish its automation limits, and they differ by account age,
follower count, and verification status. What holds in practice:

- **Keep `delay` at 2000ms or higher.** The defaults in this repo are chosen to
  look like a fast human rather than a script.
- **Stay under a few hundred write actions per day.** Unfollows, follows, likes,
  and deletes all draw on the same budget.
- **Stop when actions start failing silently.** A button that no longer responds
  means you are being throttled. Continuing turns a soft throttle into a
  temporary lock.
- **Spread big jobs over days.** A 5,000-account cleanup is a week of runs, not
  an afternoon.

Scripts print their progress as they go. If the count stops climbing while the
page keeps scrolling, stop the run.

### Stopping a run

Reload the page. Every script is scoped to the page it runs on and holds no
state elsewhere, so a refresh ends it immediately. Scripts with
`exportOnComplete` write their JSON when they finish normally, so a run you
abort early will not produce one.

---

## Sweeping a whole profile

[`engageProfile.js`](../scripts/engageProfile.js) is the one to reach for when
you want to like, repost, and reply to everything an account has posted. It
opens a floating panel, walks the profile to the end, verifies each action
against the DOM, rests every 20 posts, backs off when X pushes back, and
remembers what it did so a reload resumes. Replies come from your templates or
from an LLM given a one-line brief; Grok works straight from the console, other
providers need the extension. Details in [engage.md](engage.md).

## Command line and library alternatives

The same jobs are available with more control from the CLI and the Node.js
library, which stream results, resume, and export to CSV or Google Sheets:

```bash
npx xactions profile nasa
npx xactions non-followers YOUR_USERNAME
npx xactions tweets nasa --limit 200 --output tweets.csv
```

See the [CLI reference](cli-reference.md), the [examples](../examples/), and the
[getting started guide](getting-started.md).

---

## The catalog

<!-- AUTOGEN:SCRIPTS start -->

_97 scripts. Generated by `npm run docs:scripts` from the header of each file in [`scripts/`](../scripts/)._

| Script | What it does | Run it on |
|--------|--------------|-----------|
| [`accountHealthMonitor`](../scripts/accountHealthMonitor.js) | Computing a 0-100 account health score | `x.com/USERNAME` |
| [`algorithmBuilder`](../scripts/algorithmBuilder.js) | Training X's algorithm by engaging with niche content | `x.com/home or x.com/search` |
| [`articlePublisher`](../scripts/articlePublisher.js) | Publishing long-form articles on X (Premium+ required) | `x.com/compose/article` |
| [`audienceDemographics`](../scripts/audienceDemographics.js) | Analyzing follower bios, niches, locations, verified status | `x.com/USERNAME/followers` |
| [`audienceOverlap`](../scripts/audienceOverlap.js) | Analyzing shared followers between X accounts | `x.com/ACCOUNT/followers` |
| [`auditFollowers`](../scripts/auditFollowers.js) | Auditing follower quality on X/Twitter | `x.com/USERNAME/followers` |
| [`autoEngage`](../scripts/autoEngage.js) | Automated engagement on X/Twitter | `x.com/home or any feed` |
| [`autoPlugReplies`](../scripts/autoPlugReplies.js) | Auto-replying to your viral tweets with a plug | `x.com/YOUR_USERNAME` |
| [`autoReply`](../scripts/autoReply.js) | Auto-replying to tweets matching keyword triggers | `x.com/home or any timeline/search` |
| [`autoRepost`](../scripts/autoRepost.js) | Auto-reposting tweets matching keywords or users | `x.com/home or any timeline/search` |
| [`backupAccount`](../scripts/backupAccount.js) | Backing up your X/Twitter profile and tweets as JSON | `x.com/YOUR_USERNAME` |
| [`bestTimeToPost`](../scripts/bestTimeToPost.js) | Finding optimal posting times via engagement heatmap | `x.com/USERNAME` |
| [`blockBots`](../scripts/blockBots.js) | Detecting and blocking bot accounts on X/Twitter | `x.com/USERNAME/followers` |
| [`bookmarkManager`](../scripts/bookmarkManager.js) | Exporting and clearing bookmarks on X/Twitter | `x.com/i/bookmarks` |
| [`bookmarkOrganizer`](../scripts/bookmarkOrganizer.js) | Categorizing bookmarks by keywords on X/Twitter | `x.com/i/bookmarks` |
| [`bulkDeleteTweets`](../scripts/bulkDeleteTweets.js) | Bulk deleting tweets with filters | `x.com/YOUR_USERNAME (your profile)` |
| [`businessAnalytics`](../scripts/businessAnalytics.js) | X/Twitter business analytics and brand monitoring | `x.com or business.x.com` |
| [`businessTools`](../scripts/businessTools.js) | Brand mention monitoring and sentiment analysis | `x.com/search or any timeline` |
| [`clearAllBookmarks`](../scripts/clearAllBookmarks.js) | Clearing all bookmarks on X/Twitter | `x.com/i/bookmarks` |
| [`clearAllReposts`](../scripts/clearAllReposts.js) | Removing all reposts/retweets from your profile | `x.com/YOUR_USERNAME (your profile)` |
| [`competitorAnalysis`](../scripts/competitorAnalysis.js) | Comparing competitor account stats and engagement | `x.com (any page)` |
| [`contentCalendar`](../scripts/contentCalendar.js) | Analyzing posting patterns and schedule visualization | `x.com/USERNAME (your profile)` |
| [`contentRepurposer`](../scripts/contentRepurposer.js) | Repurposing top tweets into threads, storms, blog outlines | `x.com/YOUR_USERNAME` |
| [`continuousMonitor`](../scripts/continuousMonitor.js) | Continuous auto-refresh monitoring of followers/following | `x.com/USERNAME/followers or /following` |
| [`createPoll`](../scripts/createPoll.js) | Creating a poll tweet on X/Twitter | `x.com` |
| [`creatorStudio`](../scripts/creatorStudio.js) | Analyzing account analytics and content performance | `x.com/USERNAME (your profile)` |
| [`detectUnfollowers`](../scripts/detectUnfollowers.js) | Detecting who unfollowed you on X/Twitter | `x.com/USERNAME/followers` |
| [`discoveryExplore`](../scripts/discoveryExplore.js) | Scraping trending topics and search results on X/Twitter | `x.com/explore` |
| [`dmExporter`](../scripts/dmExporter.js) | Browser console script to export X/Twitter DM conversations | `x.com/messages` |
| [`dmManager`](../scripts/dmManager.js) | Sending DMs and exporting conversations on X/Twitter | `x.com/messages` |
| [`downloadAccountData`](../scripts/downloadAccountData.js) | Triggering X/Twitter's official data archive download | `x.com/settings/download_your_data` |
| [`editProfile`](../scripts/editProfile.js) | Browser console script to update X/Twitter profile fields | `x.com/settings/profile` |
| [`engagementAnalytics`](../scripts/engagementAnalytics.js) | Scraping engagement metrics from a profile | `x.com/USERNAME` |
| [`engagementBooster`](../scripts/engagementBooster.js) | Boosting engagement — like & reply to matching tweets | `x.com/home or any timeline/search` |
| [`engagementLeaderboard`](../scripts/engagementLeaderboard.js) | Tracking who engages most with your content | `x.com/YOUR_USERNAME` |
| [`engagementManager`](../scripts/engagementManager.js) | Liking, bookmarking, or replying to visible tweets | `x.com/home or any timeline` |
| [`engageProfile`](../scripts/engageProfile.js) | Like, repost, and comment on every post in a feed: a profile, a search, a list, a hashtag, or home | `x.com/USERNAME, a search, a list, a hashtag, or x.com/home` |
| [`followerGrowthTracker`](../scripts/followerGrowthTracker.js) | Tracking follower growth over time on X/Twitter | `x.com/USERNAME (any profile page)` |
| [`followRatioManager`](../scripts/followRatioManager.js) | Analyzing and optimizing your follow/following ratio | `x.com/YOUR_USERNAME` |
| [`grokIntegration`](../scripts/grokIntegration.js) | Interacting with Grok AI on X | `x.com/i/grok` |
| [`hashtagAnalytics`](../scripts/hashtagAnalytics.js) | Analyzing hashtag frequency and engagement | `x.com/search or any timeline` |
| [`joinCommunities`](../scripts/joinCommunities.js) | Discovering and joining X communities by keyword | `x.com/i/communities/suggested` |
| [`keywordLiker`](../scripts/keywordLiker.js) | Like only posts containing specific keywords — with a prompt input box | `x.com/home or any feed/search page` |
| [`keywordMonitor`](../scripts/keywordMonitor.js) | Monitoring timeline keywords and alerting on matches | `x.com/search?q=keyword or x.com/home` |
| [`leaveAllCommunities`](../scripts/leaveAllCommunities.js) | Leaving all X communities | `x.com/USERNAME/communities` |
| [`listManager`](../scripts/listManager.js) | Creating and managing X/Twitter lists | `x.com/i/lists` |
| [`manageBookmarks`](../scripts/manageBookmarks.js) | Browser console script to export and manage X/Twitter bookmarks | `x.com/i/bookmarks` |
| [`manageLists`](../scripts/manageLists.js) | Browser console script to manage X/Twitter Lists | `x.com/i/lists` |
| [`manageMutedWords`](../scripts/manageMutedWords.js) | Bulk-adding muted words on X/Twitter | `x.com/settings/muted_keywords` |
| [`manageNotifications`](../scripts/manageNotifications.js) | Browser console script to scrape and manage X/Twitter notifications | `x.com/notifications` |
| [`manageSettings`](../scripts/manageSettings.js) | Browser console script to export and audit X/Twitter settings | `x.com/settings` |
| [`massBlock`](../scripts/massBlock.js) | Mass blocking users on X/Twitter | `x.com (followers, following, search, or any page with user cells)` |
| [`massUnblock`](../scripts/massUnblock.js) | Mass unblocking users on X/Twitter | `x.com/settings/blocked` |
| [`massUnmute`](../scripts/massUnmute.js) | Mass unmuting users on X/Twitter | `x.com/settings/muted` |
| [`monitorAccount`](../scripts/monitorAccount.js) | Tracking follows/unfollows on any public account | `x.com/USERNAME/followers or /following` |
| [`multiAccountTimelineLiker`](../scripts/multiAccountTimelineLiker.js) | Like the entire timeline of multiple X accounts in sequence | `x.com` |
| [`muteByKeywords`](../scripts/muteByKeywords.js) | Muting users by tweet keywords on X/Twitter | `x.com (any timeline or search page)` |
| [`naturalFlow`](../scripts/naturalFlow.js) | Simulate a natural browsing session: scroll, like, reply, retweet, follow, and check notifications on a human rhythm | `x.com/home` |
| [`newFollowersAlert`](../scripts/newFollowersAlert.js) | Detecting new followers on X/Twitter | `x.com/USERNAME/followers` |
| [`notificationManager`](../scripts/notificationManager.js) | Scraping and filtering notifications on X/Twitter | `x.com/notifications` |
| [`personaEngine`](../scripts/personaEngine.js) | Analyzing your posting style and generating a persona profile | `x.com/YOUR_USERNAME` |
| [`pinTweetManager`](../scripts/pinTweetManager.js) | Pinning your best-performing tweet | `x.com/YOUR_USERNAME (your profile)` |
| [`pollCreator`](../scripts/pollCreator.js) | Browser console script to create polls on X/Twitter | `x.com/compose/tweet` |
| [`postComposer`](../scripts/postComposer.js) | Browser console script to compose and post tweets, threads, and polls | `x.com` |
| [`postThread`](../scripts/postThread.js) | Posting a thread of connected tweets on X/Twitter | `x.com` |
| [`premiumFeatures`](../scripts/premiumFeatures.js) | Browser console script to check X/Twitter Premium status and features | `x.com` |
| [`premiumManager`](../scripts/premiumManager.js) | Detecting Premium tier and features on X/Twitter | `x.com` |
| [`profileManager`](../scripts/profileManager.js) | Scraping profile data from any X/Twitter profile page | `x.com/USERNAME` |
| [`publishArticle`](../scripts/publishArticle.js) | Publishing articles on X/Twitter (Premium+) | `x.com/compose/article` |
| [`qrCodeSharing`](../scripts/qrCodeSharing.js) | Generating a QR code for any X/Twitter profile | `x.com/USERNAME` |
| [`quoteTweetAutomation`](../scripts/quoteTweetAutomation.js) | Auto quote-tweeting matching tweets with templates | `x.com/home or any timeline/search` |
| [`removeFollowers`](../scripts/removeFollowers.js) | Removing followers via soft-block on X/Twitter | `x.com/USERNAME/followers` |
| [`reportSpam`](../scripts/reportSpam.js) | Reporting spam accounts on X/Twitter | `x.com (any page)` |
| [`reputationAudit`](../scripts/reputationAudit.js) | AI-score your own timeline for professional, hostile, legal, and spam risk, get a shareable score card, and clean up what it flags | `x.com/USERNAME (your own profile, or /with_replies)` |
| [`schedulePosts`](../scripts/schedulePosts.js) | Scheduling posts using X/Twitter's native scheduler | `x.com` |
| [`scrapeAnalytics`](../scripts/scrapeAnalytics.js) | Browser console script to scrape X/Twitter analytics data | `x.com/i/account_analytics or any post` |
| [`scrapeExplore`](../scripts/scrapeExplore.js) | Browser console script to scrape Explore page trends and content | `x.com/explore` |
| [`scrapeSpaces`](../scripts/scrapeSpaces.js) | Browser console script to scrape X/Twitter Spaces data | `x.com/i/spaces or a Space page` |
| [`searchSweep`](../scripts/searchSweep.js) | Delete, like, repost, or reply to every post an X search returns, e.g. from:you @someone | `x.com/search?q=...` |
| [`sendDirectMessage`](../scripts/sendDirectMessage.js) | Sending personalized DMs to multiple users on X/Twitter | `x.com/messages` |
| [`sentimentAnalyzer`](../scripts/sentimentAnalyzer.js) | Analyzing tweet sentiment using a basic lexicon | `x.com (any timeline or search)` |
| [`settingsManager`](../scripts/settingsManager.js) | Exporting settings and toggling protection on X/Twitter | `x.com/settings` |
| [`shadowbanChecker`](../scripts/shadowbanChecker.js) | Checking if your X/Twitter account is shadowbanned | `x.com (any page, logged in)` |
| [`spacesManager`](../scripts/spacesManager.js) | Scraping live and scheduled Spaces on X/Twitter | `x.com/i/spaces or x.com/explore` |
| [`threadComposer`](../scripts/threadComposer.js) | Interactive thread composing with draft persistence | `x.com` |
| [`trendingTopicMonitor`](../scripts/trendingTopicMonitor.js) | Tracking trending topics and detecting rising trends | `x.com/explore/tabs/trending` |
| [`tweetABTester`](../scripts/tweetABTester.js) | A/B testing tweet variants and comparing engagement | `x.com` |
| [`tweetPerformance`](../scripts/tweetPerformance.js) | Ranking tweets by engagement and categorizing by type | `x.com/USERNAME` |
| [`tweetPriceCorrelation`](../scripts/tweetPriceCorrelation.js) | Browser console script — correlate a founder's tweet frequency with token price movements | `x.com/USERNAME (any crypto founder's profile)` |
| [`tweetScheduleOptimizer`](../scripts/tweetScheduleOptimizer.js) | Generating an optimal weekly posting schedule | `x.com/USERNAME` |
| [`unfollowback`](../scripts/unfollowback.js) | Unfollowing non-followers on X/Twitter | `x.com/USERNAME/following` |
| [`unfollowEveryone`](../scripts/unfollowEveryone.js) | Unfollowing everyone on X/Twitter | `x.com/USERNAME/following` |
| [`unfollowWDFBLog`](../scripts/unfollowWDFBLog.js) | Unfollowing non-followers with detailed logging | `x.com/USERNAME/following` |
| [`unlikeAllPosts`](../scripts/unlikeAllPosts.js) | Unliking all your liked posts on X/Twitter | `x.com/YOUR_USERNAME/likes` |
| [`updateProfile`](../scripts/updateProfile.js) | Updating your X/Twitter profile fields | `x.com/YOUR_USERNAME` |
| [`viralTweetDetector`](../scripts/viralTweetDetector.js) | Detecting tweets with unusually high engagement (viral) | `x.com (any timeline or search)` |
| [`welcomeNewFollowers`](../scripts/welcomeNewFollowers.js) | Welcoming new followers with DMs on X/Twitter | `x.com/USERNAME/followers` |

<!-- AUTOGEN:SCRIPTS end -->

---

## Writing your own

Browser scripts in this repo follow one shape, and matching it keeps the
catalog above accurate (it is generated from these headers):

```js
// scripts/myScript.js
// One line describing what it does
// Paste in DevTools console on x.com/home
// by yourhandle

(() => {
  const CONFIG = {
    dryRun: true,
    delay: 2000,
  };

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  // ... your logic
})();
```

Rules that keep a script safe to publish:

- Wrap everything in an IIFE so it cannot collide with page globals.
- Put every tunable value in a `CONFIG` object at the top, not inline.
- Default `dryRun` to `true` for anything that writes.
- Never hardcode a delay below 1000ms.
- Log progress. A silent script is indistinguishable from a hung one.

Then regenerate the catalog:

```bash
npm run docs:scripts
```

See [CONTRIBUTING.md](../CONTRIBUTING.md).

---

## Related

- [Getting Started](getting-started.md) — install the CLI and library
- [CLI Reference](cli-reference.md) — the same operations from a terminal
- [Troubleshooting](troubleshooting.md) — when a script finds nothing
- [Examples](../examples/) — runnable Node.js programs
