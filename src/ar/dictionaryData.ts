/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Pre-extracted genuine ArUco dictionary bitstrings sourced verbatim from:
 *   - ARUCO_MIP_36h12: js-aruco2 (MIT, Copyright 2017 Rafael Muñoz Salinas / 2020 Damiano Falcioni)
 *   - ARUCO_4X4_250:   js-aruco2 / OpenCV predefined_dictionaries.hpp (3-clause BSD, Copyright 2013 OpenCV Foundation)
 *                      (first 50 entries match OpenCV DICT_4X4_50; all 250 match DICT_4X4_250).
 *
 * Encoding convention (matches js-aruco2 & OpenCV):
 *   Bit '1' = white module, Bit '0' = black module.
 *   Rows are stored top-to-bottom, left-to-right across the inner data grid.
 *
 * Extracted directly from node_modules/js-aruco2 for browser/ESM safety without CommonJS shims.
 * The marker generation service wraps this behind an independent interface so backends stay swappable.
 */

import { ArucoDictionaryId, ArucoDictionarySpec } from './types';

export interface RawDictionaryData {
  spec: ArucoDictionarySpec;
  /** Inner data bits encoded as hexadecimal strings of exact length `nBits` when left-padded in binary. */
  hexCodes: readonly string[];
}

export const ARUCO_DICTIONARIES: Record<ArucoDictionaryId, RawDictionaryData> = {
  ARUCO_MIP_36h12: {
    spec: {
      id: 'ARUCO_MIP_36h12',
      displayName: 'ARUCO_MIP_36h12 (6×6 data, 250 IDs)',
      compatibilityNote: 'Default js-aruco2 & C++ ArUco dictionary with τ = 12 Hamming distance for strong false-positive rejection.',
      dataBitsSize: 6,
      totalGridSize: 8,
      nBits: 36,
      minHammingDistance: 12,
      markerCount: 250,
      recommendedMinOuterMm: 28,
    },
    hexCodes: ["d2b63a09d","6001134e5","1206fbe72","ff8ad6cb4","85da9bc49","b461afe9c","6db51fe13","5248c541f","8f34503","8ea462ece","eac2be76d","1af615c44","b48a49f27","2e4e1283b","78b1f2fa8","27d34f57e","89222fff1","4c1669406","bf49b3511","dc191cd5d","11d7c3f85","16a130e35","e29f27eff","428d8ae0c","90d548477","2319cbc93","c3b0c3dfc","424bccc9","2a081d630","762743d96","d0645bf19","f38d7fd60","c6cbf9a10","3c1be7c65","276f75e63","4490a3f63","da60acd52","3cc68df59","ab46f9dae","88d533d78","b6d62ec21","b3c02b646","22e56d408","ac5f5770a","aaa993f66","4caa07c8d","5c9b4f7b0","aa9ef0e05","705c5750","ac81f545e","735b91e74","8cc35cee4","e44694d04","b5e121de0","261017d0f","f1d439eb5","a1a33ac96","174c62c02","1ee27f716","8b1c5ece9","6a05b0c6a","d0568dfc","192d25e5f","1adbeccc8","cfec87f00","d0b9dde7a","88dcef81e","445681cb9","dbb2ffc83","a48d96df1","b72cc2e7d","c295b53f","f49832704","9968edc29","9e4e1af85","8683e2d1b","810b45c04","6ac44bfe2","645346615","3990bd598","1c9ed0f6a","c26729d65","83993f795","3ac05ac5d","357adff3b","d5c05565","2f547ef44","86c115041","640fd9e5f","ce08bbcf7","109bb343e","c21435c92","35b4dfce4","459752cf2","ec915b82c","51881eed0","2dda7dc97","2e0142144","42e890f99","9a8856527","8e80d9d80","891cbcf34","25dd82410","239551d34","8fe8f0c70","94106a970","82609b40c","fc9caf36","688181d11","718613c08","f1ab7629","a357bfc18","4c03b7a46","204dedce6","ad6300d37","84cc4cd09","42160e5c4","87d2adfa8","7850e7749","4e750fc7c","bf2e5dfda","d88324da5","234b52f80","378204514","abdf2ad53","365e78ef9","49caa6ca2","3c39ddf3","c68c5385d","5bfcbbf67","623241e21","abc90d5cc","388c6fe85","da0e2d62d","10855dfe9","4d46efd6b","76ea12d61","9db377d3d","eed0efa71","e6ec3ae2f","441faee83","ba19c8ff5","313035eab","6ce8f7625","880dab58d","8d3409e0d","2be92ee21","d60302c6c","469ffc724","87eebeed3","42587ef7a","7a8cc4e52","76a437650","999e41ef4","7d0969e42","c02baf46b","9259f3e47","2116a1dc0","9f2de4d84","effac29","7b371ff8c","668339da9","d010aee3f","1cd00b4c0","95070fc3b","f84c9a770","38f863d76","3646ff045","ce1b96412","7a5d45da8","14e00ef6c","5e95abfd8","b2e9cb729","36c47dd7","b8ee97c6b","e9e8f657","d4ad2ef1a","8811c7f32","47bde7c31","3adadfb64","6e5b28574","33e67cd91","2ab9fdd2d","8afa67f2b","e6a28fc5e","72049cdbd","ae65dac12","1251a4526","1089ab841","e2f096ee0","b0caee573","fd6677e86","444b3f518","be8b3a56a","680a75cfc","ac02baea8","97d815e1c","1d4386e08","1a14f5b0e","e658a8d81","a3868efa7","3668a9673","e8fc53d85","2e2b7edd5","8b2470f13","f69795f32","4589ffc8e","2e2080c9c","64265f7d","3d714dd10","1692c6ef1","3e67f2f49","5041dad63","1a1503415","64c18c742","a72eec35","1f0f9dc60","a9559bc67","f32911d0d","21c0d4ffc","e01cef5b0","4e23a3520","aa4f04e49","e1c4fcc43","208e8f6e8","8486774a5","9e98c7558","2c59fb7dc","9446a4613","8292dcc2e","4d61631","d05527809","a0163852d","8f657f639","cca6c3e37","cb136bc7a","fc5a83e53","9aa44fc30","bdec1bd3c","e020b9f7c","4b8f35fb0","b8165f637","33dc88d69","10a2f7e4d","c8cb5ff53","de259ff6b","46d070dd4","32d3b9741","7075f1c04","4d58dbea0"],
  },
  ARUCO_4X4_250: {
    spec: {
      id: 'ARUCO_4X4_250',
      displayName: 'OpenCV DICT_4X4_250 (4×4 data, 250 IDs)',
      compatibilityNote: 'Matches OpenCV DICT_4X4_250 (IDs 0–49 match DICT_4X4_50). Larger cells print cleanly at smaller sizes.',
      dataBitsSize: 4,
      totalGridSize: 6,
      nBits: 16,
      minHammingDistance: 3,
      markerCount: 250,
      recommendedMinOuterMm: 20,
    },
    hexCodes: ["b532","f9a","332d","9946","549e","79cd","9e2e","c4f2","feda","cf56","f991","11a7","eb7","2a0f","24b1","263e","4665","6600","6c5e","76af","868b","b02b","ccd5","dd82","fe47","9471","ace4","a554","2123","346f","4415","57b2","9ecf","f0cb","8ae","929","1875","4ff","df6","1c5a","1718","2a28","328c","38b2","24e8","2eeb","2d3f","4b64","502e","5013","5194","5568","5d41","5f97","6801","6867","6124","61e9","6b12","6fe5","67df","7e1b","80a0","8344","8ba2","937a","846c","852a","859c","9c89","9fa1","bb7c","bc04","b65b","bfc8","b7ab","ca1f","c962","d958","d3d5","cc98","c7a0","c537","e95d","f925","fbbb","ee2a","f74d","3575","8aad","7617","acf","64b","2dc1","49d8","43f4","4f36","4fd3","69e4","70c7","7a6e","b4ea","ed4f","fce7","fea6","25","43","a88","a86","26f","1c","97","837","a31","9c6","b01","9fb","b58","1082","182d","1078","1073","1274","12b1","1af9","1306","c0e","cf1","433","c9f","ef2","efd","74c","fa4","72f","5b5","f91","7db","1ee4","1439","1d80","15c8","1f8b","15ba","1db1","2080","28e9","22a2","2853","2af0","22f7","2940","2146","29b9","2b9c","2bb2","38ca","382e","3007","38e7","3a49","3a65","325d","3b88","391d","3bd3","2647","2780","2faa","2d14","25de","2553","2f77","3448","3ca8","3c41","340d","34fb","369a","3de0","356a","3d09","3ded","3fc4","3f6c","37ce","3d5c","3d76","37b0","3f17","3fff","48e5","4268","4a2d","4160","4951","41dd","4bdf","584f","5a48","5816","505d","5afa","5ab5","5123","5b8a","5919","5135","4c69","46c1","4e0b","445f","4e59","4d83","4d7d","47d8","4773","5c85","5e44","562b","5cbb","55c3","5f6e","5feb","5d12","555e","6270","6215","61c2","6b20","6345","6b5c","6b5b","780c","7acf","787f","7980","71e5","7174","79b6","71d3","7b33","646a","66a8","6ea7","6e91","6522","6dcb","678d","6d31"],
  },
};
