/**
 * The lists of the Animal Health Regulations web form
 * (animal-health-regulations-web-form.js), and the conditions that decide
 * which of their options are offered and which pages are asked: a species
 * only for the pathogens it is reported for, and the species name page only
 * when the species is "Other". The pages refer to them by the ids exported
 * here.
 *
 * Designed in the Defra Forms Designer (form "sdo-web-report") and
 * reproduced with their identifiers, like the pages. The species offered per
 * pathogen go beyond the design: the extra species and the pathogen
 * conditions.
 */

export const PATHOGENS_LIST_ID = 'ddb93155-a4da-4c4e-997d-97304502ecce'
export const SPECIES_LIST_ID = '66349b4d-1e7a-4df9-92f9-0e350623aa83'
export const COUNTRIES_LIST_ID = '8bb3b2d3-48d7-42cb-82d8-0b693612cb71'

// The questions whose answers the conditions test
export const PATHOGEN_FIELD_ID = '895fc55c-4e8f-4658-8a33-b55806b5f080'
export const SPECIES_FIELD_ID = '49552cdb-d6f9-431f-bf5a-21f6948f5b94'

export const SPECIES_IS_OTHER_CONDITION_ID =
  '7105cc0a-1561-4582-96a4-cdf277acebc8'

const OTHER_SPECIES_ITEM_ID = 'ffd982a8-ac55-452a-aa1a-623cf0dec234'

// The pathogens, by list item id, and the conditions that show a species
// only for the pathogens it is reported for
const PATHOGENS = {
  mycoplasma: '57faaaa0-0121-4027-bd2f-39e04ff336bf',
  campylobacter: '0feaa881-d0cb-4cff-9a08-df66c90ee2d0',
  bvdv: 'f41b569c-e86e-4661-9545-2df884d7a22a',
  bhv: '693b205b-7805-457e-83eb-f9f565326a87',
  map: 'ed795271-43c8-4040-8f50-bff84ed35be6',
  prrsv: 'cbdb34fe-4990-4c21-a3e6-d06802732ae2',
  tritrichomonas: '67fec981-093e-4d7d-9565-9e290316dfa6'
}

// Designed as "Is Avian mycoplasmosis" (form "sdo-web-report")
const PATHOGEN_IS_MYCOPLASMA_CONDITION_ID =
  'db827126-c5d6-4751-957d-9800f0f7c68c'
const PATHOGEN_IS_BOVINE_CONDITION_ID = '4f2b8d1c-6a3e-4c7f-9b0d-2e5a8c1f6d3b'
const PATHOGEN_IS_MAP_CONDITION_ID = '8c1d5e2a-3f7b-4a9c-8d6e-1b4f7a2c9e5d'
const PATHOGEN_IS_PRRSV_CONDITION_ID = 'a7e3c9f1-2d8b-4e6a-b5c0-9f1d3a7e8b2c'

/**
 * A condition that holds when the selected pathogen is one of the given ones
 * @param {string} id - condition id
 * @param {string} itemId - id of the condition's single item
 * @param {string} displayName - how the designer names it
 * @param {string[]} pathogenItemIds - ids of the pathogen list items
 */
function pathogenCondition(id, itemId, displayName, pathogenItemIds) {
  return {
    id,
    displayName,
    items: [
      {
        id: itemId,
        componentId: PATHOGEN_FIELD_ID,
        operator: 'is',
        type: 'ListItemRef',
        value: { itemId: pathogenItemIds, listId: PATHOGENS_LIST_ID }
      }
    ]
  }
}

/**
 * A species offered only while the given condition holds
 * @param {string} id - list item id
 * @param {string} name - the species, shown and stored as is
 * @param {string} condition - id of the pathogen condition
 */
function speciesItem(id, name, condition) {
  return { id, text: name, value: name, condition }
}

export const conditions = [
  {
    id: SPECIES_IS_OTHER_CONDITION_ID,
    displayName: 'Selected Species is "Other"',
    items: [
      {
        id: 'b5c812e8-cde0-438f-8ffe-853b5a5eed64',
        componentId: SPECIES_FIELD_ID,
        operator: 'is',
        type: 'ListItemRef',
        value: {
          itemId: [OTHER_SPECIES_ITEM_ID],
          listId: SPECIES_LIST_ID
        }
      }
    ]
  },
  // Which species are offered depends on the pathogen: several pathogen
  // ids in one condition means "any of them"
  pathogenCondition(
    PATHOGEN_IS_MYCOPLASMA_CONDITION_ID,
    'ef85f195-c4d1-4501-9cc6-06c76e536e34',
    'Is Avian mycoplasmosis',
    [PATHOGENS.mycoplasma]
  ),
  pathogenCondition(
    PATHOGEN_IS_BOVINE_CONDITION_ID,
    'c2d9f4a6-1e7b-4b3c-8a5d-6f0e2b9c4d1a',
    'Pathogen is reported for cattle, bison and buffalo',
    [
      PATHOGENS.campylobacter,
      PATHOGENS.bvdv,
      PATHOGENS.bhv,
      PATHOGENS.map,
      PATHOGENS.tritrichomonas
    ]
  ),
  pathogenCondition(
    PATHOGEN_IS_MAP_CONDITION_ID,
    '5b8e2c7d-9a1f-4d6b-b3e8-7c4a0f2d9e6b',
    'Pathogen is Mycobacterium avium subsp. paratuberculosis',
    [PATHOGENS.map]
  ),
  pathogenCondition(
    PATHOGEN_IS_PRRSV_CONDITION_ID,
    'e6a1d8b3-4c2f-4e9a-a7d5-0b3c8f1e2a9d',
    'Pathogen is PRRSV',
    [PATHOGENS.prrsv]
  )
]

export const lists = [
  {
    id: PATHOGENS_LIST_ID,
    name: 'pathogens',
    title: 'Pathogens',
    type: 'string',
    items: [
      {
        id: '57faaaa0-0121-4027-bd2f-39e04ff336bf',
        text: 'Mycoplasma gallisepticum / M. meleagridis',
        value: 'Mycoplasma gallisepticum / M. meleagridis'
      },
      {
        id: '0feaa881-d0cb-4cff-9a08-df66c90ee2d0',
        text: 'Campylobacter fetus subsp. venerealis',
        value: 'Campylobacter fetus subsp. venerealis'
      },
      {
        // Shown without the template's dashes. The value stays the
        // template's: the workbook and the diagnostic tests catalogue
        // (qualifying-tests.js) match on it.
        id: 'f41b569c-e86e-4661-9545-2df884d7a22a',
        text: 'Bovine Virus Diarrhoea Virus 1 (BVDV-1) or BVDV (1 and 2 not differentiated)',
        value:
          'Bovine Virus Diarrhoea Virus 1 (BVDV-1) or BVDV (-1 and -2 not differentiated)'
      },
      {
        id: '693b205b-7805-457e-83eb-f9f565326a87',
        text: 'Bovine Herpes Virus 1 (BHV-1)',
        value: 'Bovine Herpes Virus 1 (BHV-1)'
      },
      {
        id: 'ed795271-43c8-4040-8f50-bff84ed35be6',
        text: 'Mycobacterium avium subsp. paratuberculosis (Map)',
        value: 'Mycobacterium avium subsp. paratuberculosis (Map)'
      },
      {
        id: 'cbdb34fe-4990-4c21-a3e6-d06802732ae2',
        text: 'Porcine reproductive and respiratory syndrome virus 1 (PRRSV-1) or PRRSV (1 and 2 not differentiated)',
        value:
          'Porcine reproductive and respiratory syndrome virus - 1 (PRRSV-1) or PRRSV (-1 and -2 not differentiated)'
      },
      {
        id: '67fec981-093e-4d7d-9565-9e290316dfa6',
        text: 'Tritrichomonas foetus',
        value: 'Tritrichomonas foetus'
      }
    ]
  },
  {
    // Each species is offered for the pathogens it is reported for (see
    // the pathogen conditions); "Other" is offered for every pathogen
    id: SPECIES_LIST_ID,
    name: 'species',
    title: 'Species',
    type: 'string',
    items: [
      speciesItem(
        'b21f9fc1-fd1d-456a-81a4-27049096e57b',
        'Chicken',
        PATHOGEN_IS_MYCOPLASMA_CONDITION_ID
      ),
      speciesItem(
        '4f3337dd-1047-4255-bca0-00c1bd183f2b',
        'Turkey',
        PATHOGEN_IS_MYCOPLASMA_CONDITION_ID
      ),
      speciesItem(
        '5d2ef6cb-dfee-4a16-9ad8-369213b80eb3',
        'Domestic cattle',
        PATHOGEN_IS_BOVINE_CONDITION_ID
      ),
      speciesItem(
        '2f7c4a9e-8d1b-4e5f-a6c3-9b0d7e2f1a8c',
        'Sheep',
        PATHOGEN_IS_MAP_CONDITION_ID
      ),
      speciesItem(
        '9d3e1b6f-2a8c-4f7d-b4e9-1c5a8d0f3b7e',
        'Goat',
        PATHOGEN_IS_MAP_CONDITION_ID
      ),
      speciesItem(
        '6a2f8e4c-5b9d-4c1a-8f3e-7d0b2c9a5e1f',
        'Deer',
        PATHOGEN_IS_MAP_CONDITION_ID
      ),
      speciesItem(
        '3c9b7d2e-1f4a-4b8c-9e6d-5a2f0c8b4d7a',
        'Camelid',
        PATHOGEN_IS_MAP_CONDITION_ID
      ),
      speciesItem(
        '1243cb40-c6e8-463a-9302-15bffda800c7',
        'Bison',
        PATHOGEN_IS_BOVINE_CONDITION_ID
      ),
      speciesItem(
        'd0ef001e-24b2-4df8-a90d-51917a6880bf',
        'Buffalo',
        PATHOGEN_IS_BOVINE_CONDITION_ID
      ),
      speciesItem(
        'b8f5c3a1-7e2d-4a9f-8c6b-0d4e1f9a3c2b',
        'Domestic pig',
        PATHOGEN_IS_PRRSV_CONDITION_ID
      ),
      speciesItem(
        '7e4d2b9c-3a6f-4d1e-9b8a-2c5f0e7d4a1b',
        'Wild boar',
        PATHOGEN_IS_PRRSV_CONDITION_ID
      ),
      {
        id: OTHER_SPECIES_ITEM_ID,
        text: 'Other (please specify on the next page)',
        value: 'Other'
      }
    ]
  },
  {
    id: COUNTRIES_LIST_ID,
    name: 'countries',
    title: 'Countries',
    type: 'string',
    items: [
      {
        id: '06de1592-cd9c-424b-9dd0-12b1ac5c23db',
        text: 'England',
        value: 'England'
      },
      {
        id: 'b35b2953-3ade-41d4-b147-9ad709d5544f',
        text: 'Scotland',
        value: 'Scotland'
      },
      {
        id: 'a859acca-3f22-4658-8109-b27777b65321',
        text: 'Wales',
        value: 'Wales'
      },
      {
        id: 'fdf5348b-1387-4b19-ac0f-a3a00c741b90',
        text: 'Unknown',
        value: 'Unknown'
      }
    ]
  }
]
