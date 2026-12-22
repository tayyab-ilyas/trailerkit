// captured from the trailerkit landing page with reanimate; written for reel.motion
window.TRAILERKIT_MOTION = {
 "hero": {
  "trigger": "load",
  "source": "https://tayyab-ilyas.github.io/trailerkit/",
  "rows": [
   {
    "sel": "a.tag",
    "prop": "transform",
    "from": "translateY(18px)",
    "to": "none",
    "delay": 0,
    "dur": 0.9,
    "ease": "cubic-bezier(0.2, 0.8, 0.2, 1)"
   },
   {
    "sel": "a.tag",
    "prop": "opacity",
    "from": 0,
    "to": 1,
    "delay": 0,
    "dur": 0.9,
    "ease": "cubic-bezier(0.2, 0.8, 0.2, 1)"
   },
   {
    "sel": "#hero-h",
    "prop": "transform",
    "from": "translateY(18px)",
    "to": "none",
    "delay": 0.06,
    "dur": 0.9,
    "ease": "cubic-bezier(0.2, 0.8, 0.2, 1)"
   },
   {
    "sel": "#hero-h",
    "prop": "opacity",
    "from": 0,
    "to": 1,
    "delay": 0.06,
    "dur": 0.9,
    "ease": "cubic-bezier(0.2, 0.8, 0.2, 1)"
   },
   {
    "sel": "p.hero__lead",
    "prop": "transform",
    "from": "translateY(18px)",
    "to": "none",
    "delay": 0.14,
    "dur": 0.9,
    "ease": "cubic-bezier(0.2, 0.8, 0.2, 1)"
   },
   {
    "sel": "p.hero__lead",
    "prop": "opacity",
    "from": 0,
    "to": 1,
    "delay": 0.14,
    "dur": 0.9,
    "ease": "cubic-bezier(0.2, 0.8, 0.2, 1)"
   },
   {
    "sel": "div.hero__actions",
    "prop": "transform",
    "from": "translateY(18px)",
    "to": "none",
    "delay": 0.2,
    "dur": 0.9,
    "ease": "cubic-bezier(0.2, 0.8, 0.2, 1)"
   },
   {
    "sel": "div.hero__actions",
    "prop": "opacity",
    "from": 0,
    "to": 1,
    "delay": 0.2,
    "dur": 0.9,
    "ease": "cubic-bezier(0.2, 0.8, 0.2, 1)"
   },
   {
    "sel": "p.hero__meta",
    "prop": "transform",
    "from": "translateY(18px)",
    "to": "none",
    "delay": 0.24,
    "dur": 0.9,
    "ease": "cubic-bezier(0.2, 0.8, 0.2, 1)"
   },
   {
    "sel": "p.hero__meta",
    "prop": "opacity",
    "from": 0,
    "to": 1,
    "delay": 0.24,
    "dur": 0.9,
    "ease": "cubic-bezier(0.2, 0.8, 0.2, 1)"
   },
   {
    "sel": "#film",
    "prop": "transform",
    "from": "translateY(18px)",
    "to": "none",
    "delay": 0.3,
    "dur": 1.2,
    "ease": "cubic-bezier(0.2, 0.8, 0.2, 1)"
   },
   {
    "sel": "#film",
    "prop": "opacity",
    "from": 0,
    "to": 1,
    "delay": 0.3,
    "dur": 1.2,
    "ease": "cubic-bezier(0.2, 0.8, 0.2, 1)"
   }
  ]
 },
 "ghost-hover": {
  "trigger": "hover",
  "source": "https://tayyab-ilyas.github.io/trailerkit/ + `.hero__actions a.btn--ghost` (\"See the five styles\")",
  "rows": [
   {
    "sel": ".hero__actions a.btn--ghost",
    "prop": "translateY",
    "from": "0px",
    "to": "-1px",
    "delay": 0,
    "dur": 0.2,
    "ease": "cubic-bezier(0.2, 0.8, 0.2, 1)"
   },
   {
    "sel": ".hero__actions a.btn--ghost",
    "prop": "border-color",
    "from": "#3a3a3a",
    "to": "#9a9894",
    "delay": 0,
    "dur": 0.2,
    "ease": "ease"
   }
  ]
 }
};
