import { defineModel } from 'bowerbird:modeling'

// never finishes: the sandbox's time limit has to stop it
export default defineModel({
  name: 'runaway',
  build() {
    for (;;) {}
  },
})
