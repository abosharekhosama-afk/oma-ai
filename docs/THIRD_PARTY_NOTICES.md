# Third-party notices

Packages added for the Planable UI implementation base. Licenses were read from each package `package.json` before use. No AGPL or GPL dependency was added.

| Package                     | Version | Repository                                     | License |
| --------------------------- | ------- | ---------------------------------------------- | ------- |
| antd                        | 6.6.5   | https://github.com/ant-design/ant-design       | MIT     |
| @ant-design/icons           | 6.3.4   | https://github.com/ant-design/ant-design-icons | MIT     |
| @ant-design/nextjs-registry | 1.3.0   | https://github.com/ant-design/nextjs-registry  | MIT     |
| @ant-design/cssinjs         | 2.1.2   | https://github.com/ant-design/cssinjs          | MIT     |
| dayjs                       | 1.11.23 | https://github.com/iamkun/dayjs                | MIT     |

`@ant-design/cssinjs` is a transitive dependency of `antd` and `@ant-design/nextjs-registry`. `dayjs` is a direct dependency of `@oma/ui` and `@oma/web` because Ant Design `DatePicker` uses it.

`@ant-design/pro-components` is not installed.

## Adaptive strategy learning loop

The adaptive (self-adjusting) strategy engine in
`packages/domain/src/strategy/adaptive.ts` was **written in-house for OMA**.
No third-party source code was copied into this repository, and no new
runtime dependency was added for this feature.

The design was informed by studying the published contextual-bandit
approach of these open-source projects (reference only):

| Project                                                                | License      | How it was used                                                                           |
| ---------------------------------------------------------------------- | ------------ | ----------------------------------------------------------------------------------------- |
| [Vowpal Wabbit](https://github.com/VowpalWabbit/vowpal_wabbit)         | BSD-3-Clause | Reference for contextual-bandit exploration/exploitation concepts                         |
| [MABWiser](https://github.com/fidelity/mabwiser)                       | Apache-2.0   | Reference for bandit policy structure                                                     |
| [contextualbandits](https://github.com/david-cortes/contextualbandits) | BSD-2-Clause | Reference for UCB-style exploration bonuses                                               |
| [GrowthBook](https://github.com/growthbook/growthbook) (core)          | MIT          | Reference for experiment-analysis concepts only; **enterprise directories were not used** |
| [PyMC-Marketing](https://github.com/pymc-labs/pymc-marketing)          | Apache-2.0   | Reference for future marketing-mix/budget modelling; not integrated                       |
| [Robyn](https://github.com/facebookexperimental/Robyn)                 | MIT          | Reference for future budget allocation; not integrated                                    |
| [Prophet](https://github.com/meta/prophet)                             | MIT          | Reference for future forecasting; not integrated                                          |
| [Darts](https://github.com/unit8co/darts)                              | Apache-2.0   | Reference for future anomaly detection; not integrated                                    |
| [CAMeL Tools](https://github.com/CAMeL-Lab/camel_tools)                | MIT          | Reference for future Arabic sentiment work; not integrated                                |
| [postiz-cheap](https://github.com/SamurAIGPT/postiz-cheap)             | MIT          | Reference for social scheduler/AI writer/calendar patterns (timing feature); not integrated |
| [Darts](https://github.com/unit8co/darts)                              | Apache-2.0   | Reference for time-series forecasting/anomaly concepts behind heatmap calibration          |
| [Prophet](https://github.com/meta/prophet)                             | MIT          | Reference for seasonality/forecasting concepts behind activity heatmap                      |

Explicitly **not** used, to keep OMA commercially closed without copyleft
obligations:

- **Postiz** (`gitroomhq/postiz-app`) — AGPL-3.0. Studied as product
  reference only; no code copied.
- **Mixpost** (`inovector/mixpost`) — AGPL-3.0. Studied as product
  reference only; no code copied.
- **Brightbean Studio** (`brightbeanxyz/brightbean-studio`) — AGPL-3.0.
  Not used; no code copied.
- **TryPost** (`trypostit/trypost`) — license unconfirmed; not used and
  no code copied until its license is verified.

No ready-made open-source project for best-time-to-post was found in the
2026-12-22 GitHub research, so the publish/promotion timing engine is
written inside OMA; the projects above are references only.
- **GrowthBook enterprise** directories — commercial license; not used.

If any of the permissively licensed projects above is ever integrated as a
real dependency, its copyright notice and license text must be added here
and shipped with the product as its license requires.

## Scheduler & publishing intelligence

The scheduler engine in
`packages/domain/src/analytics/scheduler-intelligence.ts` (posting
slots/queue fill, evergreen recycling, smart calendar, deterministic
forecast/anomaly detection, performance board, learned hashtag groups,
winning templates, scoped agent API keys) was **written in-house for
OMA**. No third-party source code was copied and no runtime dependency
was added. The agent-API idea (scoped keys for external agents) is
inspired by the general pattern only.

Design references (permissive licenses, reference only):

| Project | License | How it was used |
| --- | --- | --- |
| [postiz-cheap](https://github.com/SamurAIGPT/postiz-cheap) | MIT | Reference for social scheduler/calendar/queue patterns |
| [Darts](https://github.com/unit8co/darts) | Apache-2.0 | Reference for time-series forecasting/anomaly concepts |
| [Prophet](https://github.com/meta/prophet) | MIT | Reference for seasonality/forecast-interval concepts |
| [Vowpal Wabbit](https://github.com/VowpalWabbit/vowpal_wabbit) | BSD-3-Clause | Reference for contextual-bandit concepts |
| [MABWiser](https://github.com/fidelity/mabwiser) | Apache-2.0 | Reference for bandit policy structure |
| [contextualbandits](https://github.com/david-cortes/contextualbandits) | BSD-2-Clause | Reference for UCB-style exploration |

Explicitly **not** used: Postiz (AGPL-3.0), Mixpost (AGPL-3.0),
Brightbean Studio (AGPL-3.0) — product reference only, no code copied;
TryPost — license unconfirmed, not used.

## Website scanner intelligence

The scanner engine in `packages/domain/src/brand/scanner-intelligence.ts`
(multi-strategy field merge with per-field confidence/evidence, clean
main-content Markdown, respectful request-queue policy, feed/hreflang/
GraphQL read-only discovery, schema-guided extraction, semantic dedupe,
price/availability change events) was **written in-house for OMA**. No
third-party source code was copied and no runtime dependency was added.
Boundaries: no browser rendering by default, no bot-wall/CAPTCHA bypass,
no stealth, robots/politeness honoured, same-origin public data only.

Design references (reference only):

| Project | License | How it was used |
| --- | --- | --- |
| [Crawl4AI](https://github.com/unclecode/crawl4ai) | Apache-2.0 | Reference for multi-strategy extraction patterns |
| [Trafilatura](https://github.com/adbar/trafilatura) | Apache-2.0 | Reference for clean main-text extraction |
| [Crawlee](https://github.com/apify/crawlee) | Apache-2.0 | Reference for request-queue/session patterns |
| [Scrapy](https://github.com/scrapy/scrapy) | BSD-3-Clause | Reference for crawler architecture |
| [Cheerio](https://github.com/cheeriojs/cheerio) | MIT | Reference for HTML parsing patterns |

Explicitly **not** used: **Firecrawl** (`firecrawl/firecrawl`) — AGPL-3.0.
Product/idea reference only; no code copied, so OMA stays commercially
closed without copyleft obligations.
