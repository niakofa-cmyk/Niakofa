import { useState } from "react";

const shipPrompts = [
  "Draw a spaceship that can carry a crew to Mars. Label a window, a safe place to rest, and one tool for exploring.",
  "Design a ship that can visit an icy moon. Where does the crew sit, and how could it collect a sample?",
  "Sketch a ship that can visit an asteroid. Mark its windows, engines, and a safe way home.",
];

export default function KidsLearnCreateSection() {
  const [shipPromptIndex, setShipPromptIndex] = useState(0);
  const [showRoverRoute, setShowRoverRoute] = useState(false);

  return (
    <section
      className="kids-learn-create"
      id="kids-learn-create"
      aria-labelledby="learn-create-title"
      data-testid="section-kids-learn-create"
    >
      <div className="learn-create-heading">
        <div>
          <p className="kids-eyebrow">Small questions, big ideas</p>
          <h2 id="learn-create-title">Learn &amp; <em>create.</em></h2>
        </div>
        <p>Try a short space quiz, gather a few Mars facts, or make a design of your own. These activities stay in this page.</p>
      </div>

      <div className="learn-create-grid">
        <article className="activity-card activity-card-mars" data-testid="card-kids-mars-facts">
          <p className="activity-kicker">MARS FIELD NOTES · SCIENCE</p>
          <h3>Meet the Red Planet</h3>
          <ul className="mars-facts">
            <li>Mars is the fourth planet from the Sun.</li>
            <li>Rusty iron in the ground gives Mars its reddish color.</li>
            <li>Its two moons are named Phobos and Deimos.</li>
          </ul>
          <a
            href="https://spaceplace.nasa.gov/all-about-mars/en/"
            target="_blank"
            rel="noopener noreferrer"
            data-testid="link-nasa-mars"
          >
            Read NASA’s Mars guide <span aria-hidden="true">↗</span>
          </a>
          <small>External official NASA source · opens in a new tab</small>
        </article>

        <article className="activity-card activity-card-draw" data-testid="card-kids-spaceship-prompt">
          <p className="activity-kicker">DRAW · DESIGN · IMAGINE</p>
          <h3>Design a spaceship</h3>
          <p className="activity-prompt" aria-live="polite" data-testid="text-kids-spaceship-prompt">
            {shipPrompts[shipPromptIndex]}
          </p>
          <button
            type="button"
            className="activity-action"
            onClick={() => setShipPromptIndex((current) => (current + 1) % shipPrompts.length)}
            data-testid="button-kids-new-spaceship-prompt"
          >
            Try another drawing prompt
          </button>
          <a
            href="https://spaceplace.nasa.gov/art-challenge/en/"
            target="_blank"
            rel="noopener noreferrer"
            data-testid="link-nasa-art-challenge"
          >
            Visit NASA’s art challenge <span aria-hidden="true">↗</span>
          </a>
          <small>External official NASA activity · opens in a new tab</small>
        </article>

        <article className="activity-card activity-card-stem" data-testid="card-kids-rover-route">
          <p className="activity-kicker">STEM · PAPER AND PENCIL</p>
          <h3>Plan a rover route</h3>
          <p>Draw a 5 × 5 grid. Start at A1 and reach E5. Put rocks at B1, C3, and D4, then write a route that avoids them.</p>
          <button
            type="button"
            className="activity-action"
            aria-expanded={showRoverRoute}
            aria-controls="rover-route-hint"
            onClick={() => setShowRoverRoute((shown) => !shown)}
            data-testid="button-kids-rover-route-hint"
          >
            {showRoverRoute ? "Hide sample route" : "Show a sample route"}
          </button>
          {showRoverRoute && (
            <p id="rover-route-hint" className="activity-route-hint" role="status" data-testid="text-kids-rover-route-hint">
              Down, right, right, right, right, then down three squares.
            </p>
          )}
          <small>No special equipment needed. Ask a grown-up if you want help.</small>
        </article>

        <article className="activity-card activity-card-explore" data-testid="card-kids-more-activities">
          <p className="activity-kicker">CURATED · NASA SPACE PLACE</p>
          <h3>More hands-on activities</h3>
          <p>Browse NASA Space Place ideas for making, observing, and exploring.</p>
          <a
            href="https://spaceplace.nasa.gov/menu/activities/"
            target="_blank"
            rel="noopener noreferrer"
            data-testid="link-nasa-activities"
          >
            Browse NASA activities <span aria-hidden="true">↗</span>
          </a>
          <small>External official NASA site · a grown-up can review the page</small>
        </article>
      </div>
    </section>
  );
}
