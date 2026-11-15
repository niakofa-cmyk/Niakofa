import { Component, lazy, Suspense, useState, type ReactNode } from "react";
import { resolveWarForMarsLaunch } from "@/config/kids-content";
import "./kids.css";

type SparkProps = { className?: string };

const KidsLearnCreateSection = lazy(() => import("@/pages/KidsLearnCreateSection"));

class KidsContentErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  override render() {
    if (this.state.failed) {
      return (
        <section className="kids-learn-create kids-content-error" id="kids-learn-create" role="alert" data-testid="status-kids-content-error">
          <p className="kids-eyebrow">Activities unavailable</p>
          <h2>We couldn’t load this section.</h2>
          <p>Try reloading the page to open the learning and creative activities.</p>
          <button type="button" className="activity-action" onClick={() => window.location.reload()} data-testid="button-kids-content-retry">
            Reload activities
          </button>
        </section>
      );
    }
    return this.props.children;
  }
}

function KidsContentLoading() {
  return (
    <section className="kids-learn-create kids-content-loading" id="kids-learn-create" role="status" aria-busy="true" data-testid="status-kids-content-loading">
      <p className="kids-eyebrow">Learn &amp; create</p>
      <h2>Getting the activities ready…</h2>
    </section>
  );
}

function OrbitMark({ className = "" }: SparkProps) {
  return (
    <svg className={className} viewBox="0 0 72 72" fill="none" aria-hidden="true">
      <circle cx="36" cy="36" r="25" stroke="currentColor" strokeWidth="2" />
      <ellipse cx="36" cy="36" rx="33" ry="12" stroke="currentColor" strokeWidth="2" transform="rotate(-32 36 36)" />
      <circle cx="57" cy="18" r="5" fill="currentColor" />
      <circle cx="20" cy="51" r="3" fill="currentColor" />
    </svg>
  );
}

function KidsHeader({ projectPage = false }: { projectPage?: boolean }) {
  return (
    <header className="kids-header" data-testid="kids-header">
      <a className="kids-wordmark" href="/kids/" data-testid="link-kids-home-brand" aria-label="Niakofa Kids home">
        <span className="kids-wordmark-mark" aria-hidden="true">n.</span>
        <span>niakofa<span className="kids-wordmark-kids">kids</span></span>
      </a>
      <nav aria-label="Main navigation" className="kids-nav">
        <a href={projectPage ? "/kids/#kids-discovery" : "#kids-discovery"} data-testid="link-kids-discover">Explore</a>
        <a href={projectPage ? "/kids/#for-grownups" : "#for-grownups"} data-testid="link-kids-for-grownups">For grown-ups</a>
        <a className="kids-nav-feature" href={projectPage ? "/kids/" : "/kids/wfm/about"} data-testid="link-kids-war-for-mars">{projectPage ? "Kids home" : "War for Mars"} <span aria-hidden="true">{projectPage ? "↗" : "↗"}</span></a>
      </nav>
    </header>
  );
}

function SparkMark({ className = "" }: SparkProps) {
  return (
    <svg className={className} viewBox="0 0 32 32" fill="none" aria-hidden="true">
      <path d="M16 2.5 19.5 12.5 29.5 16 19.5 19.5 16 29.5 12.5 19.5 2.5 16 12.5 12.5 16 2.5Z" fill="currentColor" />
    </svg>
  );
}

function KidsFooter() {
  return (
    <footer className="kids-footer" data-testid="kids-footer">
      <a className="kids-wordmark kids-wordmark-footer" href="/kids/" data-testid="link-kids-footer-home">
        <span className="kids-wordmark-mark" aria-hidden="true">n.</span>
        <span>niakofa<span className="kids-wordmark-kids">kids</span></span>
      </a>
      <p>Help today. Pay it forward tomorrow.</p>
      <a href="/kids/wfm/about" data-testid="link-footer-war-for-mars">Meet War for Mars <span aria-hidden="true">↗</span></a>
    </footer>
  );
}

function KiteIllustration() {
  return (
    <svg className="kids-kite-art" viewBox="0 0 570 460" role="img" aria-labelledby="kite-title kite-desc">
      <title id="kite-title">A bright little world in motion</title>
      <desc id="kite-desc">A coral kite circles a sunny yellow planet beneath a field of tiny stars.</desc>
      <circle cx="328" cy="219" r="154" fill="#DFF7F6" />
      <circle cx="326" cy="218" r="115" fill="#FFC94A" />
      <path d="M229 207c24-35 57-53 98-53 40 0 72 17 96 50-26 17-57 26-94 26-38 0-71-8-100-23Z" fill="#FF735D" />
      <path d="M242 265c25 27 55 41 90 41 35 0 65-14 88-41-27-19-57-28-89-28-33 0-63 9-89 28Z" fill="#F08C79" />
      <ellipse cx="322" cy="219" rx="160" ry="58" fill="none" stroke="#102B47" strokeWidth="3" transform="rotate(-23 322 219)" />
      <circle cx="452" cy="158" r="11" fill="#00CFFF" stroke="#102B47" strokeWidth="3" />
      <path d="m129 124 66 42-63 50-3-92Z" fill="#FF735D" stroke="#102B47" strokeWidth="4" strokeLinejoin="round" />
      <path d="m133 128 4 79 56-41-60-38Z" fill="#FFAB98" />
      <path d="M129 216c-25 28-10 41 8 28 19-14 27-3 11 12-15 14-1 27 14 12" fill="none" stroke="#102B47" strokeWidth="3" strokeLinecap="round" />
      <path d="M129 217c3 45 17 66 41 66" fill="none" stroke="#102B47" strokeWidth="2" strokeDasharray="4 7" />
      <path d="m102 86 5 13 13 5-13 5-5 13-5-13-13-5 13-5 5-13Zm371 145 4 10 10 4-10 4-4 10-4-10-10-4 10-4 4-10Z" fill="#00A9C7" />
      <circle cx="184" cy="325" r="5" fill="#FF735D" />
      <circle cx="477" cy="92" r="4" fill="#FF735D" />
      <path d="M104 347c34-28 67-40 101-37" fill="none" stroke="#00A9C7" strokeWidth="3" strokeLinecap="round" />
      <path d="M419 365c25-26 49-37 74-33" fill="none" stroke="#FF735D" strokeWidth="3" strokeLinecap="round" />
    </svg>
  );
}

function CommunityIllustration() {
  return (
    <svg viewBox="0 0 520 340" className="community-art" role="img" aria-labelledby="community-title community-desc">
      <title id="community-title">Small acts, shared in a circle</title>
      <desc id="community-desc">Three abstract colorful figures share a glowing circle.</desc>
      <circle cx="260" cy="171" r="126" fill="#DDF6F2" />
      <circle cx="260" cy="171" r="78" fill="#FFC94A" />
      <path d="M230 174c11-28 30-42 57-42 17 0 31 7 43 21-11 34-31 51-62 51-19 0-34-10-45-30" fill="#FF735D" />
      <circle cx="190" cy="119" r="29" fill="#00B6C9" />
      <path d="M141 252c4-55 20-83 49-83s46 28 50 83" fill="#102B47" />
      <circle cx="323" cy="116" r="27" fill="#FF9F89" />
      <path d="M279 252c4-52 18-78 44-78s42 26 46 78" fill="#00AFC5" />
      <circle cx="260" cy="83" r="7" fill="#FF735D" />
      <path d="m256 84-16-28m18 27 19-28" stroke="#102B47" strokeWidth="3" strokeLinecap="round" />
      <path d="M90 273c32 18 64 23 95 14m151 5c36 6 67 0 96-18" fill="none" stroke="#102B47" strokeWidth="3" strokeLinecap="round" />
      <circle cx="105" cy="89" r="5" fill="#00AFC5" />
      <circle cx="407" cy="94" r="6" fill="#FF735D" />
      <path d="m404 241 5 11 11 5-11 5-5 11-5-11-11-5 11-5 5-11Z" fill="#FFC94A" />
    </svg>
  );
}

export function KidsHomePage() {
  const [challengeQuestion, setChallengeQuestion] = useState(0);
  const [challengeAnswer, setChallengeAnswer] = useState<number | null>(null);
  const [challengeComplete, setChallengeComplete] = useState(false);
  const wfmLaunch = resolveWarForMarsLaunch();

  const challenge = [
    {
      question: "Which planet is sometimes called the Red Planet?",
      answers: ["Venus", "Mars", "Mercury"],
      correct: 1,
      note: "Mars is sometimes called the Red Planet because rusty iron in the ground gives it a reddish color.",
    },
    {
      question: "What are Mars’s two moons called?",
      answers: ["Phobos and Deimos", "Io and Europa", "Titan and Triton"],
      correct: 0,
      note: "Mars has two moons: Phobos and Deimos.",
    },
    {
      question: "How many planets are closer to the Sun than Mars?",
      answers: ["One", "Two", "Four"],
      correct: 1,
      note: "Mars is the fourth planet from the Sun, after Mercury, Venus, and Earth.",
    },
  ];

  const answerChallenge = (answer: number) => {
    if (challengeAnswer !== null || challengeComplete) return;
    setChallengeAnswer(answer);
  };

  const moveChallengeForward = () => {
    if (challengeQuestion === challenge.length - 1) {
      setChallengeComplete(true);
      return;
    }
    setChallengeQuestion((current) => current + 1);
    setChallengeAnswer(null);
  };

  const resetChallenge = () => {
    setChallengeQuestion(0);
    setChallengeAnswer(null);
    setChallengeComplete(false);
  };

  return (
    <div className="kids-site">
      <a className="kids-skip-link" href="#kids-main" data-testid="link-kids-skip-main">Skip to content</a>
      <KidsHeader />
      <main id="kids-main">
        <section className="kids-hero" aria-labelledby="kids-title" data-testid="section-kids-hero">
          <div className="kids-hero-copy">
            <p className="kids-eyebrow"><span className="eyebrow-dot" /> A little corner of the global village</p>
            <h1 id="kids-title">Big-hearted<br /><em>little worlds.</em></h1>
            <p className="kids-hero-lede">A place for families to discover stories, ideas and playful projects shaped by the belief that good things travel further when we share them.</p>
            <a className="kids-pill-link" href="#kids-discovery" data-testid="link-kids-explore">Find something to explore <span aria-hidden="true">↓</span></a>
            <p className="kids-hero-motto">Help Today. Pay It Forward Tomorrow.</p>
          </div>
          <div className="kids-hero-art" data-testid="illustration-kids-hero">
            <div className="hero-art-note note-one">made for curious minds</div>
            <KiteIllustration />
            <div className="hero-art-note note-two">kindness has no borders</div>
            <span className="hero-art-index" aria-hidden="true">01 / 03</span>
          </div>
        </section>

        <div className="kids-ribbon" aria-label="Niakofa Kids values" data-testid="kids-values-ribbon">
          <span>Curiosity</span><i aria-hidden="true" /><span>Kindness</span><i aria-hidden="true" /><span>Imagination</span><i aria-hidden="true" /><span>Community</span>
        </div>

        <section className="kids-intro kids-section" id="our-world" aria-labelledby="world-title" data-testid="section-kids-world">
          <div className="kids-intro-art"><CommunityIllustration /></div>
          <div className="kids-intro-copy">
            <p className="kids-eyebrow">The world is our neighborhood</p>
            <h2 id="world-title">Growing up<br />with <em>goodwill.</em></h2>
            <p>Niakofa Kids is the family destination within Niakofa: an invitation to explore a more connected world, where helping one another is something we learn, talk about and carry with us.</p>
            <p>We believe the biggest ideas can begin with a small question, a shared story, or simply noticing what someone else might need.</p>
            <div className="kids-side-note"><SparkMark className="side-note-star" /><span>Help today.<br /><strong>Pass it on tomorrow.</strong></span></div>
          </div>
        </section>

        <section className="kids-feature" id="kids-games" aria-labelledby="featured-title" data-testid="section-kids-game-catalog">
          <div className="feature-topline"><span>GAME CATALOG</span><span>ONE FEATURED TITLE</span></div>
          <div className="feature-content">
            <div className="feature-copy">
            <p className="kids-eyebrow">Featured game · sign-in required</p>
              <h2 id="featured-title">War for<br /><em>Mars</em></h2>
              <p>War for Mars is a featured game in Niakofa Kids. Gameplay and sign-in on this domain are being verified; learn about the project and family guidance here.</p>
              <div className="wfm-game-actions">
                {wfmLaunch.status === "available" ? (
                  <a
                    className="wfm-play-button"
                    href={wfmLaunch.href}
                    target={wfmLaunch.external ? "_blank" : undefined}
                    rel={wfmLaunch.external ? "noopener noreferrer" : undefined}
                    data-testid="link-wfm-play-now"
                  >
                    Play Now <span aria-hidden="true">↗</span>
                  </a>
                ) : (
                  <p
                    className={`wfm-launch-status${wfmLaunch.status === "invalid" ? " is-error" : ""}`}
                    role={wfmLaunch.status === "invalid" ? "alert" : "status"}
                    data-testid="status-wfm-launch"
                  >
                    {wfmLaunch.status === "coming-soon" && "Coming soon · game not yet available"}
                    {wfmLaunch.status === "unverified" && "Play link awaiting verification"}
                    {wfmLaunch.status === "invalid" && "Play link unavailable · please check back later"}
                  </p>
                )}
                <a className="feature-link" href="/kids/wfm/about" data-testid="link-kids-feature-war-for-mars">Learn More <span aria-hidden="true">↗</span></a>
              </div>
            </div>
            <div className="feature-art" aria-hidden="true">
              <div className="feature-orbit orbit-a" /><div className="feature-orbit orbit-b" />
              <div className="feature-planet"><span className="planet-crater crater-a" /><span className="planet-crater crater-b" /><span className="planet-crater crater-c" /></div>
              <SparkMark className="feature-star star-a" /><SparkMark className="feature-star star-b" />
              <span className="feature-caption">A Niakofa Kids game project</span>
            </div>
          </div>
          <div className="feature-bottomline"><span>AGE GUIDANCE NOT YET PUBLISHED</span><span>{wfmLaunch.status === "available" ? "WEB GAME · SIGN-IN REQUIRED" : "GAME ROUTE · UNAVAILABLE"}</span></div>
        </section>

        <section className="discovery-section" id="kids-discovery" aria-labelledby="discovery-title" data-testid="section-kids-discovery">
          <div className="discovery-heading">
            <div>
              <p className="kids-eyebrow"><span className="eyebrow-dot" /> Curated for curious families</p>
              <h2 id="discovery-title">Watch &amp; <em>explore.</em></h2>
            </div>
            <p>Browse a child-focused NASA Space Place video collection. Videos are not embedded here and will not autoplay.</p>
          </div>
          <div className="video-collection-card" data-testid="card-kids-watch">
            <div className="video-collection-icon" aria-hidden="true"><span className="watch-symbol" /></div>
            <div className="video-collection-copy">
              <p className="activity-kicker">NASA SPACE PLACE · EXTERNAL VIDEO COLLECTION</p>
              <h3>Watch the wonder</h3>
              <p>Choose a space video on NASA Space Place. Nothing plays until a viewer chooses it on that site.</p>
            </div>
            <a href="https://spaceplace.nasa.gov/menu/videos/" target="_blank" rel="noopener noreferrer" data-testid="link-nasa-videos">
              Browse videos <span aria-hidden="true">↗</span>
            </a>
          </div>
          <p className="discovery-parent-note"><strong>Exploring together?</strong> NASA Space Place opens in a new tab and is outside Niakofa. A grown-up can review its video pages and privacy information before children browse.</p>
        </section>

        <KidsContentErrorBoundary>
          <Suspense fallback={<KidsContentLoading />}>
            <KidsLearnCreateSection />
          </Suspense>
        </KidsContentErrorBoundary>

        <section className="challenge-section" aria-labelledby="challenge-title" data-testid="section-kids-challenge">
          <div className="challenge-decor" aria-hidden="true"><span /><span /><span /></div>
          <div className="challenge-intro">
            <p className="kids-eyebrow">A quick Mars space quiz</p>
            <h2 id="challenge-title">Think it through.<br /><em>Pass it on.</em></h2>
            <p>Three quick questions about Mars. No score to keep, and your answers are not saved.</p>
            <span className="challenge-local-note">Stays right here · no information collected</span>
          </div>
          <div className="challenge-panel" data-testid="card-kids-challenge">
            {challengeComplete ? (
              <div className="challenge-finish" data-testid="status-kids-challenge-complete" aria-live="polite">
                <span className="challenge-count">THAT’S THE WHOLE ORBIT</span>
                <h3>Wonder looks good on you.</h3>
                <p>You explored all three questions. Share one with someone nearby, or take another trip around.</p>
                <button type="button" className="challenge-action" onClick={resetChallenge} data-testid="button-kids-challenge-reset">Start again</button>
              </div>
            ) : (
              <>
                <div className="challenge-progress">
                  <span className="challenge-count" data-testid="text-kids-challenge-count">QUESTION {challengeQuestion + 1} OF {challenge.length}</span>
                  <div className="challenge-progress-track" role="progressbar" aria-label="Challenge progress" aria-valuemin={1} aria-valuemax={challenge.length} aria-valuenow={challengeQuestion + 1}>
                    <span style={{ width: `${((challengeQuestion + 1) / challenge.length) * 100}%` }} />
                  </div>
                </div>
                <h3 id="challenge-question">{challenge[challengeQuestion].question}</h3>
                <div className="challenge-answers" role="group" aria-labelledby="challenge-question">
                  {challenge[challengeQuestion].answers.map((answer, index) => {
                    const selected = challengeAnswer === index;
                    const isCorrect = index === challenge[challengeQuestion].correct;
                    const answerState = challengeAnswer === null ? "" : isCorrect ? " is-correct" : selected ? " is-incorrect" : "";
                    return (
                      <button
                        type="button"
                        className={`challenge-answer${answerState}`}
                        key={answer}
                        onClick={() => answerChallenge(index)}
                        disabled={challengeAnswer !== null}
                        aria-pressed={selected}
                        data-testid={`button-kids-challenge-answer-${index + 1}`}
                      >
                        <span className="answer-letter">{String.fromCharCode(65 + index)}</span>{answer}
                      </button>
                    );
                  })}
                </div>
                {challengeAnswer !== null && (
                  <div className="challenge-feedback" aria-live="polite" data-testid="status-kids-challenge-answer">
                    <strong>{challengeAnswer === challenge[challengeQuestion].correct ? "That’s it." : "Good thinking."}</strong>
                    <p>{challenge[challengeQuestion].note}</p>
                    <button type="button" className="challenge-action" onClick={moveChallengeForward} data-testid="button-kids-challenge-next">
                      {challengeQuestion === challenge.length - 1 ? "Finish the challenge" : "Next question"}
                    </button>
                  </div>
                )}
              </>
            )}
          </div>
        </section>

        <section className="kids-grownups kids-section" id="for-grownups" aria-labelledby="grownups-title" data-testid="section-kids-grownups">
          <div className="grownups-heading">
            <p className="kids-eyebrow">A note for the people looking out for them</p>
            <h2 id="grownups-title">For the <em>grown-ups.</em></h2>
            <p>We want families to have clear information, not guesswork. Here’s what this destination does and does not do today.</p>
          </div>
          <div className="grownups-list">
            <article className="grownup-point">
              <span className="grownup-number">01</span>
              <div><h3>This page is just a page.</h3><p>Niakofa Kids does not ask children to sign in, submit personal information, or chat. Quiz answers and activity choices stay in the page and are not saved.</p></div>
              <span className="grownup-mark" aria-hidden="true">+</span>
            </article>
            <article className="grownup-point">
              <span className="grownup-number">02</span>
              <div><h3>External pages are separate.</h3><p>NASA links leave Niakofa. A grown-up can review the external site’s content and privacy information before children visit.</p></div>
              <span className="grownup-mark" aria-hidden="true">+</span>
            </article>
            <article className="grownup-point">
              <span className="grownup-number">03</span>
              <div><h3>War for Mars requires sign-in.</h3><p>The public entry page shows the landing page to signed-out visitors. Sign in through the existing Clerk app to enter the game UI; age guidance has not been published.</p></div>
              <span className="grownup-mark" aria-hidden="true">+</span>
            </article>
          </div>
        </section>

        <section className="kids-closing" aria-labelledby="closing-title" data-testid="section-kids-closing">
          <OrbitMark className="closing-orbit" />
          <p className="kids-eyebrow">A world made better, together</p>
          <h2 id="closing-title">The kindest thing<br />can be <em>contagious.</em></h2>
          <p>Keep exploring the Niakofa Kids corner, and follow the story of War for Mars as more is confirmed.</p>
          <a className="kids-pill-link kids-pill-link-dark" href="/kids/wfm/about" data-testid="link-kids-closing-war-for-mars">About War for Mars <span aria-hidden="true">↗</span></a>
        </section>
      </main>
      <KidsFooter />
    </div>
  );
}

function MarsIllustration() {
  return (
    <svg className="mars-illustration" viewBox="0 0 720 520" role="img" aria-labelledby="mars-title mars-desc">
      <title id="mars-title">War for Mars project artwork</title>
      <desc id="mars-desc">An imagined red planet hangs in a midnight sky, surrounded by an orbit and small stars. This is illustrative artwork, not a depiction of published gameplay.</desc>
      <circle cx="360" cy="260" r="181" fill="#15344F" />
      <circle cx="360" cy="260" r="135" fill="#FF775E" />
      <path d="M236 223c39-38 80-57 126-57 48 0 92 21 132 62-39 24-82 36-129 36-49 0-92-14-129-41Z" fill="#FF9D81" />
      <path d="M263 305c35-24 69-36 102-36 40 0 77 15 111 44-30 38-68 57-114 57-44 0-78-22-99-65Z" fill="#D95049" />
      <path d="M249 257c40 23 80 35 122 35 53 0 104-17 153-50" fill="none" stroke="#B93C3F" strokeWidth="13" strokeLinecap="round" opacity=".6" />
      <ellipse cx="362" cy="257" rx="292" ry="102" fill="none" stroke="#00CFFF" strokeWidth="2" transform="rotate(-18 362 257)" opacity=".82" />
      <circle cx="90" cy="344" r="11" fill="#FFC94A" stroke="#08182B" strokeWidth="4" />
      <circle cx="133" cy="111" r="4" fill="#F7F0DB" /><circle cx="571" cy="103" r="5" fill="#00CFFF" />
      <circle cx="610" cy="359" r="4" fill="#FFC94A" /><circle cx="184" cy="422" r="3" fill="#FF775E" />
      <path d="m522 179 6 14 14 6-14 6-6 14-6-14-14-6 14-6 6-14Zm-373 29 4 9 9 4-9 4-4 9-4-9-9-4 9-4 4-9Z" fill="#F7F0DB" />
      <path d="M49 374h36m520-177h43M177 82h21" stroke="#00CFFF" strokeWidth="2" strokeLinecap="round" opacity=".65" />
    </svg>
  );
}

export function WarForMarsLandingPage() {
  const wfmLaunch = resolveWarForMarsLaunch();
  return (
    <div className="kids-site mars-page">
      <a className="kids-skip-link" href="#mars-main" data-testid="link-mars-skip-main">Skip to content</a>
      <KidsHeader projectPage />
      <main id="mars-main">
        <section className="mars-hero" aria-labelledby="mars-heading" data-testid="section-mars-hero">
          <div className="mars-hero-text">
            <a className="mars-back-link" href="/kids/" data-testid="link-mars-back-kids"><span aria-hidden="true">←</span> Niakofa Kids</a>
            <p className="kids-eyebrow"><span className="eyebrow-dot" /> A Niakofa Kids game project</p>
            <h1 id="mars-heading">War for<br /><em>Mars.</em></h1>
            <p className="mars-lede">Open War for Mars in your browser, or read the current game information for families below.</p>
            <div className="mars-status" data-testid="status-mars-release">
              <span className="status-indicator" aria-hidden="true" />
              <span><strong>{wfmLaunch.status === "available" ? "Web game available on Niakofa" : "Web game currently unavailable"}</strong><small>A separate pilot account is required. Additional gameplay checks are ongoing.</small></span>
            </div>
            {wfmLaunch.status === "available" && (
              <a className="kids-pill-link kids-pill-link-dark" href={wfmLaunch.href} target={wfmLaunch.external ? "_blank" : undefined} rel={wfmLaunch.external ? "noopener noreferrer" : undefined} data-testid="link-mars-play-now">
                Play Now <span aria-hidden="true">↗</span>
              </a>
            )}
          </div>
          <div className="mars-hero-art" data-testid="illustration-mars">
            <MarsIllustration />
            <p className="mars-art-caption">Project illustration, not game footage.</p>
          </div>
          <div className="mars-hero-index" aria-hidden="true">PROJECT FILE / 01</div>
        </section>

        <section className="mars-platforms" aria-labelledby="platforms-title" data-testid="section-mars-platform-availability">
          <div>
            <p className="kids-eyebrow">Availability</p>
            <h2 id="platforms-title">Where to play?</h2>
          </div>
          <ul aria-label="War for Mars platform release status">
            <li data-testid="status-mars-web"><span>Web</span><strong>{wfmLaunch.status === "available" ? "Open in your browser · sign-in required" : "Currently unavailable"}</strong></li>
            <li data-testid="status-mars-ios"><span>iOS</span><strong>No verified release</strong></li>
            <li data-testid="status-mars-android"><span>Android</span><strong>No verified release</strong></li>
          </ul>
        </section>

        <section className="mars-known" aria-labelledby="known-title" data-testid="section-mars-known">
          <div className="mars-known-intro">
            <p className="kids-eyebrow">A clear picture, so far</p>
            <h2 id="known-title">What we <em>know.</em></h2>
            <p>We’d rather be specific about the few confirmed details than fill in the blanks.</p>
          </div>
          <div className="known-card">
            <div className="known-card-symbol" aria-hidden="true"><OrbitMark /></div>
            <div><span className="known-label">THE CURRENT TEST BUILD</span><h3>A five-on-five science-fiction space-combat game.</h3><p>Set around a fictional conflict between the USSF and the Accord, War for Mars lets players choose from eight ships. The current build includes two-minute Practice and six-minute Strike matches; Strike uses five-ship sides, with AI filling open seats.</p></div>
          </div>
          <div className="known-footnote"><span className="known-footnote-mark" aria-hidden="true">i</span><span>That’s the confirmed picture for now. We’ll keep this page grounded in information that’s been verified.</span></div>
        </section>

        <section className="mars-unpublished" aria-labelledby="unpublished-title" data-testid="section-mars-unpublished">
          <div className="unpublished-heading">
            <p className="kids-eyebrow">No guessing games</p>
            <h2 id="unpublished-title">What’s not<br /><em>published yet.</em></h2>
          </div>
          <div className="unpublished-content">
            <p>The web game opens at Niakofa’s <strong>/kids/wfm</strong> route. Additional gameplay, reward, and multiplayer checks remain ongoing; the launch link is not a claim that every feature is certified. No age rating has been published.</p>
            <p>We won’t present unconfirmed availability, download options, or safety claims as facts.</p>
            <div className="unpublished-stamp">NOT<br />YET<br /><span>CONFIRMED</span></div>
          </div>
        </section>

        <section className="mars-parents" aria-labelledby="parents-title" data-testid="section-mars-parents">
          <div className="parents-top">
            <span className="parents-index">A NOTE FOR FAMILIES</span>
            <span className="parents-rule" />
          </div>
          <div className="parents-body">
            <div className="parents-headline"><p className="kids-eyebrow">Parents &amp; caregivers</p><h2 id="parents-title">Clarity comes<br />before <em>curiosity.</em></h2></div>
            <div className="parents-details">
              <p>This informational page does not ask children to sign in, submit personal information, or chat. Game accounts and multiplayer run separately from this page.</p>
              <p>War for Mars has no published age rating or age guidance yet. Parents should review the game’s current safety and privacy details before signing in.</p>
               <p>The web launch is available while further gameplay and multiplayer checks continue. Availability does not establish that the game is appropriate for every age.</p>
            </div>
          </div>
          <div className="parents-bottom"><span>INFORMATION STATUS</span><strong>Web access · further checks ongoing</strong><span>AGE GUIDANCE NOT YET PUBLISHED</span></div>
        </section>

        <section className="mars-return" aria-labelledby="return-title" data-testid="section-mars-return">
          <SparkMark className="return-star" />
          <p className="kids-eyebrow">The bigger picture</p>
          <h2 id="return-title">One little project<br />in a <em>big-hearted</em> world.</h2>
          <p>Niakofa Kids is about the things that connect us: curiosity, imagination and the everyday ways we show up for one another.</p>
          <a className="kids-pill-link kids-pill-link-dark" href="/kids/" data-testid="link-mars-return-kids">Back to Niakofa Kids <span aria-hidden="true">↗</span></a>
        </section>
      </main>
      <KidsFooter />
    </div>
  );
}
