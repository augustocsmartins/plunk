import type {CropPreset} from '@plunk/shared';
import {DEFAULT_CROP_PRESET_LIST} from '@plunk/shared';

/** The crop presets the editor lists when the post has no single network to follow (the no-channel row). */
export const DEFAULT_PRESETS: CropPreset[] = [...DEFAULT_CROP_PRESET_LIST];
