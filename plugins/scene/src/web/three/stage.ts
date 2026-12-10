/**
 * The stage of a `*.scene.json`: the kit's `ModelStage` around the scene's combined model (every member under the
 * runtime's root). Where members stand and how they are posed at a moment is the runtime's (`SceneRuntime.setTime`).
 */
import { ModelStage } from '@bowerbird/three-kit/web/three/stage'

export class SceneStage extends ModelStage {}
