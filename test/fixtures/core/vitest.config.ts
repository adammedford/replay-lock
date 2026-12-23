import { stillholds } from "stillholds/vite";

export default {
  plugins: [stillholds()],
  test: {
    globals: true,
    include: ["test/**/*.test.ts"],
  },
};
