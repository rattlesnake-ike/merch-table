/* The public demo's own identity (merch-table-demo.isaac-holze.workers.dev), laid over store.json only when
   DEMO_ADMIN=1, which is only ever set in env.demo. store.json stays neutral, so a band that deploys the
   template never ships somebody else's name, card statement, links or "this is a demo" notice. */
export const DEMO_STORE = {
  name: "Northern Dogs",
  tagline: "Records, shirts and the odd thing, straight from the van.",
  description: "The merch table of Northern Dogs, a made-up five-piece from Sunnyside, Queens: a demo of a store any band can have.",
  statement_descriptor: "NORTHERN DOGS",
  demo_banner: "This is a demo store in Stripe TEST mode, so checkout really runs but no money moves. Pay with card 4242 4242 4242 4242, any future date, any CVC.",
};
